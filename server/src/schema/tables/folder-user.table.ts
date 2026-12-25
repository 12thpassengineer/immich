import {
  Column,
  CreateDateColumn,
  ForeignKeyColumn,
  Table,
  Timestamp,
  UpdateDateColumn,
  type Generated,
} from '@immich/sql-tools';
import { CreateIdColumn, UpdateIdColumn, UpdatedAtTrigger } from 'src/decorators.js';
import { FolderTable } from 'src/schema/tables/folder.table.js';
import { UserTable } from 'src/schema/tables/user.table.js';

@Table('folder_user')
@UpdatedAtTrigger('folder_user_updatedAt')
export class FolderUserTable {
  @ForeignKeyColumn(() => FolderTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true, index: false })
  folderId!: string;

  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true })
  userId!: string;

  @ForeignKeyColumn(() => UserTable, { onDelete: 'SET NULL', onUpdate: 'CASCADE', nullable: true, index: false })
  sharedById!: string | null;

  @Column({ type: 'boolean', default: false })
  canDownload!: Generated<boolean>;

  @Column({ type: 'boolean', default: false })
  canAdd!: Generated<boolean>;

  @Column({ type: 'boolean', default: false })
  canEdit!: Generated<boolean>;

  @Column({ type: 'boolean', default: false })
  canShare!: Generated<boolean>;

  @Column({ type: 'boolean', default: false })
  inTimeline!: Generated<boolean>;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;

  @CreateIdColumn({ index: true })
  createId!: Generated<string>;

  @UpdateDateColumn()
  updatedAt!: Generated<Timestamp>;

  @UpdateIdColumn({ index: true })
  updateId!: Generated<string>;
}
