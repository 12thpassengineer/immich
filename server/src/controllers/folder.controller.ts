import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import { BulkIdsDto } from 'src/dtos/asset-ids.response.dto.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import {
  FolderCreateDto,
  FolderPermissionsDto,
  FolderResponseDto,
  FolderTimelineDto,
  FolderUpdateDto,
  FolderUserParamDto,
  FolderUserResponseDto,
} from 'src/dtos/folder.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { FolderService } from 'src/services/folder.service.js';
import { UUIDParamDto } from 'src/validation.js';

const history = () => new HistoryBuilder().added('v4.0.1').alpha('v4.0.1');

@ApiTags(ApiTag.Folders)
@Controller('folders')
export class FolderController {
  constructor(private service: FolderService) {}

  @Get()
  @Authenticated({ permission: Permission.FolderRead })
  @Endpoint({
    summary: 'List folders',
    description: 'Retrieve the folders the user owns, manages or can view.',
    history: history(),
  })
  getFolders(@Auth() auth: AuthDto): Promise<FolderResponseDto[]> {
    return this.service.getAll(auth);
  }

  @Post()
  @Authenticated({ permission: Permission.FolderCreate })
  @Endpoint({ summary: 'Create a folder', description: 'Create a folder for uploaded photos.', history: history() })
  createFolder(@Auth() auth: AuthDto, @Body() dto: FolderCreateDto): Promise<FolderResponseDto> {
    return this.service.create(auth, dto);
  }

  @Put(':id')
  @Authenticated({ permission: Permission.FolderUpdate })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({ summary: 'Rename a folder', description: 'Rename a folder of uploaded photos.', history: history() })
  updateFolder(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Body() dto: FolderUpdateDto): Promise<void> {
    return this.service.update(auth, id, dto);
  }

  @Delete(':id')
  @Authenticated({ permission: Permission.FolderDelete })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Delete a folder',
    description: 'Delete a folder of uploaded photos. The photos stay in the library of their owner.',
    history: history(),
  })
  deleteFolder(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.delete(auth, id);
  }

  @Put(':id/assets')
  @Authenticated({ permission: Permission.FolderUpdate })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({ summary: 'Add photos to a folder', description: 'Move own photos to a folder.', history: history() })
  addAssetsToFolder(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Body() dto: BulkIdsDto): Promise<void> {
    return this.service.addAssets(auth, id, dto);
  }

  @Delete(':id/assets')
  @Authenticated({ permission: Permission.FolderUpdate })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Remove photos from a folder',
    description: 'Remove photos from a folder without deleting them.',
    history: history(),
  })
  removeAssetsFromFolder(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto, @Body() dto: BulkIdsDto): Promise<void> {
    return this.service.removeAssets(auth, id, dto);
  }

  @Get(':id/users')
  @Authenticated({ permission: Permission.FolderShare })
  @Endpoint({
    summary: 'List who a folder is shared with',
    description: 'Retrieve the users a folder is shared with, and their permissions.',
    history: history(),
  })
  getFolderUsers(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FolderUserResponseDto[]> {
    return this.service.getUsers(auth, id);
  }

  @Put(':id/users/:userId')
  @Authenticated({ permission: Permission.FolderShare })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Share a folder with a user',
    description: 'Share a folder and everything in it, or change the permissions of a user.',
    history: history(),
  })
  setFolderUser(
    @Auth() auth: AuthDto,
    @Param() { id, userId }: FolderUserParamDto,
    @Body() dto: FolderPermissionsDto,
  ): Promise<void> {
    return this.service.setUser(auth, id, userId, dto);
  }

  @Delete(':id/users/:userId')
  @Authenticated({ permission: Permission.FolderShare })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Stop sharing a folder with a user',
    description: 'Stop sharing a folder with a user, or leave a folder that is shared with you.',
    history: history(),
  })
  removeFolderUser(@Auth() auth: AuthDto, @Param() { id, userId }: FolderUserParamDto): Promise<void> {
    return this.service.removeUser(auth, id, userId);
  }

  @Put(':id/timeline')
  @Authenticated({ permission: Permission.FolderUpdate })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Show a shared folder in the timeline',
    description: 'Choose whether a folder that is shared with you appears in your timeline.',
    history: history(),
  })
  setFolderTimeline(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: FolderTimelineDto,
  ): Promise<void> {
    return this.service.setTimeline(auth, id, dto);
  }
}
