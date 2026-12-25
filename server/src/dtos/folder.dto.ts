import { createZodDto } from '@immich/nestjs-standard-schema/zod';
import z from 'zod';
import { UserResponseSchema } from 'src/dtos/user.dto.js';

const FolderNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((name) => !/[\\/]/.test(name), 'A folder name cannot contain a slash')
  .describe('Folder name');

const FolderPermissionsSchema = z
  .object({
    canDownload: z.boolean().describe('Can download originals'),
    canAdd: z.boolean().describe('Can add photos'),
    canEdit: z.boolean().describe('Can edit and delete photos'),
    canShare: z.boolean().describe('Can share the folder with others'),
  })
  .meta({ id: 'FolderPermissionsDto' });

const FolderResponseSchema = z
  .object({
    id: z.uuidv4().describe('Folder ID'),
    parentId: z.uuidv4().nullable().describe('Parent folder ID, if the user can see the parent'),
    name: z.string().describe('Folder name'),
    path: z.string().describe('Path of the folder'),
    owner: UserResponseSchema,
    isExternal: z.boolean().describe('Is part of an external library'),
    isReadOnly: z.boolean().describe('The files on the computer cannot be changed'),
    isShared: z.boolean().describe('Is shared with the user by someone else'),
    canView: z.boolean().describe('Can view the photos in the folder'),
    canManage: z.boolean().describe('Can manage who the folder is shared with'),
    inTimeline: z.boolean().nullable().describe('Shown in the timeline of the user, or null if that does not apply'),
    assetCount: z.int().describe('Number of photos and videos directly in the folder'),
    userCount: z.int().describe('Number of users the folder is shared with'),
    permissions: FolderPermissionsSchema,
  })
  .meta({ id: 'FolderResponseDto' });

const FolderUserResponseSchema = z
  .object({ user: UserResponseSchema, permissions: FolderPermissionsSchema })
  .meta({ id: 'FolderUserResponseDto' });

export class FolderPermissionsDto extends createZodDto(FolderPermissionsSchema) {}
export class FolderResponseDto extends createZodDto(FolderResponseSchema) {}
export class FolderUserResponseDto extends createZodDto(FolderUserResponseSchema) {}
export class FolderCreateDto extends createZodDto(
  z
    .object({ name: FolderNameSchema, parentId: z.uuidv4().optional().describe('Parent folder ID') })
    .meta({ id: 'FolderCreateDto' }),
) {}
export class FolderUpdateDto extends createZodDto(
  z
    .object({
      name: FolderNameSchema.optional(),
      parentId: z.uuidv4().nullable().optional().describe('Folder to move it to, or null for the top level'),
    })
    .meta({ id: 'FolderUpdateDto' }),
) {}
export class FolderTimelineDto extends createZodDto(
  z.object({ inTimeline: z.boolean().describe('Show the folder in the timeline') }).meta({ id: 'FolderTimelineDto' }),
) {}
export class FolderUserParamDto extends createZodDto(z.object({ id: z.uuidv4(), userId: z.uuidv4() })) {}
