import * as http from 'node:http';
import * as https from 'node:https';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { asc, eq, sql } from 'drizzle-orm';
import { testSiteProfile } from '../../database/schema';
import {
  type CreateTestSiteProfileRequest,
  type SitePasswordSource,
  type TestSettingsResponseWithProfiles,
  type TestSiteConnectResult,
  type TestSiteMutationResponse,
  type TestSiteProfile,
  type TestSiteProfileRecord,
  type TestWorkerState,
  type UpdateTestSiteProfileRequest,
} from '@shared/api.interface';
import { ProbeEnvironmentService } from '../runtime-env/probe-environment.service';
import { TestBenchWorkerService } from './test-bench-worker.service';
import { effectiveExecutorMode } from './test-executor-mode';

type SiteRow = typeof testSiteProfile.$inferSelect;

const DEFAULT_SITE_URL = 'http://localhost:3000/demo-agent';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const mask = (value: string): string => {
  const text = value.trim();
  if (!text) return '';
  if (text.includes('@')) {
    const [name, domain] = text.split('@');
    return `${name.slice(0, 2)}***@${domain}`;
  }
  if (text.length <= 4) return '***';
  return `${text.slice(0, 2)}***${text.slice(-2)}`;
};

@Injectable()
export class TestBenchSettingsService {
  private readonly envDefaults = {
    baseUrl: process.env.BASE_URL ?? '',
    loginUser: process.env.LOGIN_USER ?? '',
    loginPass: process.env.LOGIN_PASS ?? '',
  };
  private readonly passwordVault = new Map<string, string>();
  private activeProfile: { id: string; baseUrl: string; loginUser: string } | null =
    null;
  private loaded = false;
  private loading: Promise<void> | null = null;

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly environment: ProbeEnvironmentService,
    private readonly worker: TestBenchWorkerService,
  ) {}

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loading) {
      this.loading = this.loadState().finally(() => {
        this.loading = null;
      });
    }
    await this.loading;
  }

  async getSettings(env: string): Promise<TestSettingsResponseWithProfiles> {
    await this.ensureLoaded();
    const environment = await this.environment.ensureBoot(env);
    const worker: TestWorkerState | null = await this.worker.getState();
    const site = this.getRuntimeSite();
    const records = await this.listSiteProfiles();
    const profiles: TestSiteProfile[] = records.map((item) => ({
      id: item.id,
      name: item.name,
      baseUrl: item.baseUrl,
      loginUser: item.loginUser,
      selected: item.enabled,
      readOnly: false,
    }));
    return {
      env: environment.env,
      bootId: environment.bootId,
      baseUrl: site.baseUrl,
      loginUser: site.loginUser,
      loginUserMasked: mask(site.loginUser),
      loginPassSet: Boolean(site.loginPass),
      caseTimeoutSec: Number(process.env.CASE_TIMEOUT_SEC ?? '150') || 150,
      executorMode: effectiveExecutorMode(),
      worker,
      siteKey: 'default',
      defaultSafety: 'readonly',
      maxLimit: 500,
      sessionStrategy:
        'single_session：整批复用同一浏览器会话；人均按连续 seq 顺序执行。',
      dataBoundary: [
        '站点地址、登录账号与密码可在设置页维护；可在「测试网站」里保存多个网站并切换启用，密码只保存在当前控制面进程内存，不落库、不写日志。',
        '截图与报告走服务端代理，不把平台存储裸链暴露给页面。',
        '用例集支持 JSONL / CSV / YAML 通用格式导入导出，完全离线可控。',
        'P2.1 已开放连续 Q/B 用例执行；A 级用例将安全级别切为「含操作类」并勾选确认后可执行。',
      ],
      aPolicy:
        'A1–A4 默认锁定，仅供页面展示；将安全级别别切为「含操作类」并勾选确认后，可与 Q/B 一并真实执行（按原安全确认与逐台回读流程）。',
      profiles,
    };
  }

  getRuntimeSite(): {
    baseUrl: string;
    loginUser: string;
    loginPass: string;
  } {
    const baseUrl =
      this.activeProfile?.baseUrl ||
      this.envDefaults.baseUrl ||
      DEFAULT_SITE_URL;
    const isBuiltInDemo = /\/demo-agent(?:$|[/?#])/i.test(baseUrl);
    const loginUser =
      this.activeProfile?.loginUser ||
      this.envDefaults.loginUser ||
      (isBuiltInDemo ? 'demo' : '');
    const resolvedPass =
      this.resolvePassword(this.activeProfile?.id ?? '', loginUser) ||
      (isBuiltInDemo ? 'demo123' : '');
    return {
      baseUrl,
      loginUser,
      loginPass: resolvedPass,
    };
  }

  async listSiteProfiles(): Promise<TestSiteProfileRecord[]> {
    await this.ensureLoaded();
    const rows = await this.db
      .select()
      .from(testSiteProfile)
      .orderBy(asc(testSiteProfile.createdAt), asc(testSiteProfile.name));
    return rows.map((row: SiteRow) => this.toRecord(row));
  }

  async createSiteProfile(
    input: CreateTestSiteProfileRequest,
  ): Promise<TestSiteMutationResponse> {
    await this.ensureLoaded();
    const baseUrl = this.validateBaseUrl(input.baseUrl);
    const loginUser = this.validateLoginUser(input.loginUser);
    const loginPass = this.validateLoginPass(input.loginPass ?? '');
    const name = this.validateName(input.name, baseUrl, loginUser);
    const [row]: SiteRow[] = await this.db
      .insert(testSiteProfile)
      .values({ name, baseUrl, loginUser, enabled: false })
      .returning();
    if (!row) {
      throw new NotFoundException('新增网站失败，请重试');
    }
    if (loginPass) this.passwordVault.set(row.id, loginPass);
    return {
      profile: this.toRecord(row),
      message: `已添加「${row.name}」，点「启用」后下一批执行生效`,
    };
  }

  async updateSiteProfile(
    id: string,
    input: UpdateTestSiteProfileRequest,
  ): Promise<TestSiteMutationResponse> {
    await this.ensureLoaded();
    const row = await this.findRow(id);
    const baseUrl =
      input.baseUrl === undefined
        ? row.baseUrl
        : this.validateBaseUrl(input.baseUrl);
    const loginUser =
      input.loginUser === undefined
        ? row.loginUser
        : this.validateLoginUser(input.loginUser);
    const name =
      input.name === undefined
        ? row.name
        : this.validateName(input.name, baseUrl, loginUser);
    const loginPass = this.validateLoginPass(input.loginPass ?? '');
    const updated = await this.db
      .update(testSiteProfile)
      .set({ name, baseUrl, loginUser, updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(eq(testSiteProfile.id, row.id))
      .returning({ id: testSiteProfile.id });
    if (updated.length === 0) {
      throw new NotFoundException('站点不存在或已被删除');
    }
    if (loginPass) this.passwordVault.set(row.id, loginPass);
    await this.reloadActive();
    const fresh = await this.findRow(row.id);
    return {
      profile: this.toRecord(fresh),
      message: `已保存「${fresh.name}」`,
    };
  }

  async activateSiteProfile(id: string): Promise<{
    message: string;
    changed: boolean;
    sessionCleared: boolean;
  }> {
    await this.ensureLoaded();
    const target = await this.findRow(id);
    const current = this.getRuntimeSite();
    await this.db.transaction(async (tx) => {
      await tx
        .update(testSiteProfile)
        .set({ enabled: false, updatedAt: sql`CURRENT_TIMESTAMP` })
        .where(eq(testSiteProfile.enabled, true));
      await tx
        .update(testSiteProfile)
        .set({ enabled: true, updatedAt: sql`CURRENT_TIMESTAMP` })
        .where(eq(testSiteProfile.id, target.id));
    });
    await this.reloadActive();
    const changed =
      current.baseUrl !== target.baseUrl ||
      current.loginUser !== target.loginUser;
    return {
      message: `已启用「${target.name}」，下一批执行生效`,
      changed,
      sessionCleared: changed,
    };
  }

  async deleteSiteProfile(id: string): Promise<{ message: string }> {
    await this.ensureLoaded();
    const row = await this.findRow(id);
    if (row.enabled) {
      throw new BadRequestException('当前使用的网站不能删除，请先启用其他网站');
    }
    const removed = await this.db
      .delete(testSiteProfile)
      .where(eq(testSiteProfile.id, row.id))
      .returning({ id: testSiteProfile.id });
    if (removed.length === 0) {
      throw new NotFoundException('站点不存在或已被删除');
    }
    this.passwordVault.delete(row.id);
    return { message: `已删除「${row.name}」` };
  }

  async testSiteProfile(id: string): Promise<TestSiteConnectResult> {
    const row = await this.findRow(id);
    return this.probeSite(row.baseUrl);
  }

  async saveSiteSettings(input: {
    baseUrl: string;
    loginUser: string;
    loginPass?: string;
  }): Promise<{ message: string; changed: boolean; sessionCleared: boolean }> {
    await this.ensureLoaded();
    const baseUrl = this.validateBaseUrl(input.baseUrl);
    const loginUser = this.validateLoginUser(input.loginUser);
    const current = this.getRuntimeSite();
    const loginPass = this.validateLoginPass(
      input.loginPass && input.loginPass.length > 0
        ? input.loginPass
        : current.loginPass,
    );
    if (!loginPass) {
      throw new BadRequestException('当前还没有密码，请填写登录密码');
    }
    const existing = await this.db
      .select()
      .from(testSiteProfile)
      .where(eq(testSiteProfile.loginUser, loginUser))
      .limit(1);
    const row = existing[0];
    const saved: SiteRow[] = row
      ? await this.db
          .update(testSiteProfile)
          .set({ baseUrl, updatedAt: sql`CURRENT_TIMESTAMP` })
          .where(eq(testSiteProfile.id, row.id))
          .returning()
      : await this.db
          .insert(testSiteProfile)
          .values({
            name: this.profileName(baseUrl, loginUser),
            baseUrl,
            loginUser,
            enabled: false,
          })
          .returning();
    const target = saved[0];
    if (!target) {
      throw new NotFoundException('保存站点配置失败，请重试');
    }
    this.passwordVault.set(target.id, loginPass);
    await this.activateSiteProfile(target.id);
    const changed =
      current.baseUrl !== baseUrl ||
      current.loginUser !== loginUser ||
      current.loginPass !== loginPass;
    return {
      message: '站点配置已保存，下一批执行生效',
      changed,
      sessionCleared: true,
    };
  }

  async selectSiteProfile(
    id: string,
  ): Promise<{ message: string; changed: boolean; sessionCleared: boolean }> {
    return this.activateSiteProfile(id);
  }

  private async loadState(): Promise<void> {
    const rows = await this.db
      .select({ id: testSiteProfile.id })
      .from(testSiteProfile)
      .limit(1);
    if (rows.length === 0) {
      await this.db.insert(testSiteProfile).values({
        name: '默认测试网站',
        baseUrl: this.envDefaults.baseUrl || DEFAULT_SITE_URL,
        loginUser: this.envDefaults.loginUser,
        enabled: true,
      });
    }
    await this.reloadActive();
    this.loaded = true;
  }

  private async reloadActive(): Promise<void> {
    const rows = await this.db
      .select()
      .from(testSiteProfile)
      .where(eq(testSiteProfile.enabled, true))
      .limit(1);
    const row = rows[0];
    if (!row) {
      this.activeProfile = null;
      return;
    }
    this.activeProfile = {
      id: row.id,
      baseUrl: row.baseUrl,
      loginUser: row.loginUser,
    };
    this.applySite({
      baseUrl: row.baseUrl,
      loginUser: row.loginUser,
      loginPass: this.resolvePassword(row.id, row.loginUser),
    });
  }

  private applySite(input: {
    baseUrl: string;
    loginUser: string;
    loginPass: string;
  }): void {
    process.env.BASE_URL = input.baseUrl;
    process.env.LOGIN_USER = input.loginUser;
    if (input.loginPass) process.env.LOGIN_PASS = input.loginPass;
  }

  private resolvePassword(id: string, loginUser: string): string {
    const vault = id ? this.passwordVault.get(id) : '';
    if (vault) return vault;
    if (
      this.envDefaults.loginPass &&
      loginUser === this.envDefaults.loginUser
    ) {
      return this.envDefaults.loginPass;
    }
    return '';
  }

  private passwordSource(row: SiteRow): SitePasswordSource {
    if (this.passwordVault.get(row.id)) return 'memory';
    if (
      this.envDefaults.loginPass &&
      row.loginUser === this.envDefaults.loginUser
    ) {
      return 'env';
    }
    return 'missing';
  }

  private toRecord(row: SiteRow): TestSiteProfileRecord {
    return {
      id: row.id,
      name: row.name,
      baseUrl: row.baseUrl,
      loginUser: row.loginUser,
      enabled: row.enabled,
      passwordSource: this.passwordSource(row),
    };
  }

  private async findRow(id: string): Promise<SiteRow> {
    if (!UUID_PATTERN.test(id)) {
      throw new BadRequestException('站点 ID 格式不正确');
    }
    const rows = await this.db
      .select()
      .from(testSiteProfile)
      .where(eq(testSiteProfile.id, id))
      .limit(1);
    const row = rows[0];
    if (!row) {
      throw new NotFoundException('站点不存在或已被删除');
    }
    return row;
  }

  private probeSite(baseUrl: string): Promise<TestSiteConnectResult> {
    return new Promise((resolve) => {
      const startedAt = Date.now();
      let parsed: URL;
      try {
        parsed = new URL(baseUrl);
      } catch {
        resolve({
          ok: false,
          message: '站点地址不是合法的 http:// 或 https:// 地址',
          elapsedMs: 0,
        });
        return;
      }
      const isHttp = parsed.protocol === 'http:';
      const options: http.RequestOptions = {
        hostname: parsed.hostname,
        port: parsed.port || (isHttp ? 80 : 443),
        path: `${parsed.pathname || '/'}${parsed.search}`,
        method: 'GET',
        timeout: 5000,
        headers: { 'user-agent': 'agent-eval-studio/1.0' },
      };
      const onResponse = (response: http.IncomingMessage): void => {
        const statusCode = response.statusCode ?? 0;
        response.resume();
        const elapsedMs = Date.now() - startedAt;
        const ok = statusCode > 0 && statusCode < 400;
        resolve({
          ok,
          statusCode,
          elapsedMs,
          message: ok
            ? `连接成功（HTTP ${statusCode}，${elapsedMs} ms）`
            : `站点可达但返回 HTTP ${statusCode}（${elapsedMs} ms）`,
        });
      };
      const onError = (error: Error): void => {
        const elapsedMs = Date.now() - startedAt;
        resolve({
          ok: false,
          elapsedMs,
          message:
            error.message === 'timeout'
              ? '连接超时（5 秒），请检查地址与网络'
              : `连接失败：${error.message}`,
        });
      };
      const request = isHttp
        ? http.request(options, onResponse)
        : https.request({ ...options, rejectUnauthorized: false }, onResponse);
      request.on('timeout', () => {
        request.destroy(new Error('timeout'));
      });
      request.on('error', onError);
      request.end();
    });
  }

  private validateName(
    value: string | undefined,
    baseUrl: string,
    loginUser: string,
  ): string {
    const name = (value ?? '').trim();
    if (name.length > 60) {
      throw new BadRequestException('网站名称过长（最多 60 个字符）');
    }
    if (/[\r\n]/u.test(name)) {
      throw new BadRequestException('网站名称不能包含换行');
    }
    return name || this.profileName(baseUrl, loginUser);
  }

  private profileName(baseUrl: string, loginUser: string): string {
    return `${this.profileFallbackName(baseUrl)} · ${loginUser}`;
  }

  private profileFallbackName(baseUrl: string): string {
    try {
      return new URL(baseUrl).host;
    } catch {
      return baseUrl;
    }
  }

  private validateBaseUrl(value: string): string {
    const url = (value || '').trim();
    if (!url) throw new BadRequestException('站点地址不能为空');
    if (/\s/u.test(url)) {
      throw new BadRequestException('站点地址里不能有空格或换行');
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new BadRequestException('站点地址必须是完整的 http:// 或 https:// 地址');
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.host) {
      throw new BadRequestException('站点地址必须是完整的 http:// 或 https:// 地址');
    }
    return url;
  }

  private validateLoginUser(value: string): string {
    const user = (value || '').trim();
    if (!user) throw new BadRequestException('登录账号不能为空');
    if (/[\r\n]/u.test(user)) {
      throw new BadRequestException('登录账号不能包含换行');
    }
    if (user.length > 128) {
      throw new BadRequestException('登录账号过长（最多 128 个字符）');
    }
    return user;
  }

  private validateLoginPass(value: string): string {
    const pass = value || '';
    if (/[\r\n]/u.test(pass)) {
      throw new BadRequestException('登录密码不能包含换行');
    }
    if (pass.length > 256) {
      throw new BadRequestException('登录密码过长（最多 256 个字符）');
    }
    return pass;
  }
}
