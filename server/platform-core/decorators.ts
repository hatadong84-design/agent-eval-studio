import { Injectable, SetMetadata } from '@nestjs/common';

export const NEED_LOGIN_KEY = 'platform:need_login';
export const CAN_ROLE_KEY = 'platform:can_role';
export const BIND_TRIGGER_KEY = 'platform:bind_trigger';

/** 单机开源版轻量占位装饰器（请求由 LocalContextMiddleware 统一挂载本地管理员上下文） */
export const NeedLogin = (): MethodDecorator & ClassDecorator =>
  SetMetadata(NEED_LOGIN_KEY, true);

export const CanRole = (roles: string[]): MethodDecorator & ClassDecorator =>
  SetMetadata(CAN_ROLE_KEY, roles);

export const Automation = (): ClassDecorator => Injectable();

export const BindTrigger = (triggerKey: string): MethodDecorator =>
  SetMetadata(BIND_TRIGGER_KEY, triggerKey);
