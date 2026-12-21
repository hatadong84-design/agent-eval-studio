import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CanRole, NeedLogin } from '@server/platform-core';
import type {
  AssignTestCaseGroupResponse,
  DeleteTestCaseGroupResponse,
  TestCaseGroup,
  TestCaseGroupListResponse,
} from '@shared/api.interface';
import {
  AssignTestCaseGroupDto,
  CreateTestCaseGroupDto,
  UpdateTestCaseGroupDto,
} from './dto/case-group.dto';
import { TestBenchCaseGroupService } from './test-bench-case-group.service';

@Controller('api/test')
@NeedLogin()
export class TestBenchCaseGroupController {
  constructor(private readonly groups: TestBenchCaseGroupService) {}

  @Get('case-groups')
  list(): Promise<TestCaseGroupListResponse> {
    return this.groups.listGroups();
  }

  @Post('case-groups')
  @CanRole(['test_operator'])
  create(
    @Body() dto: CreateTestCaseGroupDto,
    @Req() req: Request,
  ): Promise<TestCaseGroup> {
    return this.groups.createGroup(dto.name, req.userContext.userId);
  }

  @Patch('case-groups/:id')
  @CanRole(['test_operator'])
  rename(
    @Param('id') id: string,
    @Body() dto: UpdateTestCaseGroupDto,
    @Req() req: Request,
  ): Promise<TestCaseGroup> {
    return this.groups.renameGroup(id, dto.name, req.userContext.userId);
  }

  @Delete('case-groups/:id')
  @CanRole(['test_operator'])
  remove(@Param('id') id: string): Promise<DeleteTestCaseGroupResponse> {
    return this.groups.deleteGroup(id);
  }

  @Patch('cases/group')
  @CanRole(['test_operator'])
  assign(
    @Body() dto: AssignTestCaseGroupDto,
    @Req() req: Request,
  ): Promise<AssignTestCaseGroupResponse> {
    return this.groups.assignCases(
      dto.groupId ?? null,
      dto.seqs,
      req.userContext.userId,
    );
  }
}
