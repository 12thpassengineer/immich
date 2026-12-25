import {
  Column,
  CreateDateColumn,
  ForeignKeyColumn,
  Index,
  PrimaryGeneratedColumn,
  Table,
  Timestamp,
  UpdateDateColumn,
  type Generated,
} from '@immich/sql-tools';
import { UpdateIdColumn, UpdatedAtTrigger } from 'src/decorators.js';
import { LibraryTable } from 'src/schema/tables/library.table.js';
import { UserTable } from 'src/schema/tables/user.table.js';

@Table('folder')
@UpdatedAtTrigger('folder_updatedAt')
@Index({ name: 'folder_ownerId_path_idx', columns: ['ownerId', 'path'], unique: true, where: '"libraryId" IS NULL' })
@Index({
  name: 'folder_libraryId_path_idx',
  columns: ['libraryId', 'path'],
  unique: true,
  where: '"libraryId" IS NOT NULL',
})
@Index({ name: 'folder_ancestors_idx', using: 'gin', expression: 'ancestors' })
export class FolderTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', index: false })
  ownerId!: string;

  @ForeignKeyColumn(() => LibraryTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', nullable: true, index: false })
  libraryId!: string | null;

  @ForeignKeyColumn(() => FolderTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', nullable: true })
  parentId!: string | null;

  @Column()
  name!: string;

  @Column()
  path!: string;

  @Column({ type: 'uuid', array: true })
  ancestors!: string[];

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;

  @UpdateDateColumn()
  updatedAt!: Generated<Timestamp>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  deletedAt!: Timestamp | null;

  @UpdateIdColumn({ index: true })
  updateId!: Generated<string>;
}
