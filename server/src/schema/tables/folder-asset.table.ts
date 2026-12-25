import { ForeignKeyColumn, Table } from '@immich/sql-tools';
import { AssetTable } from 'src/schema/tables/asset.table.js';
import { FolderTable } from 'src/schema/tables/folder.table.js';

@Table('folder_asset')
export class FolderAssetTable {
  @ForeignKeyColumn(() => AssetTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true, index: false })
  assetId!: string;

  @ForeignKeyColumn(() => FolderTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  folderId!: string;
}
