<script lang="ts">
  import ActionMenuItem from '#lib/components/ActionMenuItem.svelte';
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import ButtonContextMenu from '#lib/components/shared-components/context-menu/ButtonContextMenu.svelte';
  import AssetSelectControlBar from '#lib/components/timeline/AssetSelectControlBar.svelte';
  import Timeline from '#lib/components/timeline/Timeline.svelte';
  import DeleteAssetsAction from '#lib/components/timeline/actions/DeleteAssetsAction.svelte';
  import DownloadAction from '#lib/components/timeline/actions/DownloadAction.svelte';
  import SelectAllAction from '#lib/components/timeline/actions/SelectAllAction.svelte';
  import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { TimelineManager } from '#lib/managers/timeline-manager/timeline-manager.svelte.ts';
  import { createPreloadedQuery } from '#lib/queries/client.ts';
  import { getFoldersQuery } from '#lib/queries/folder.query.ts';
  import { Route } from '#lib/route.ts';
  import { getAssetBulkActions } from '#lib/services/asset.service.ts';
  import { getFolderActions, moveAssetsToFolder } from '#lib/services/folder.service.ts';
  import { countFolderAssets, getChildFolders, getFolderParents } from '#lib/utils/folder-utils.ts';
  import { ActionButton, CommandPaletteDefaultProvider, Heading, IconButton, Text } from '@immich/ui';
  import { mdiDotsVertical, mdiFolderMoveOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import type { PageData } from './$types';
  import FolderGrid from './FolderGrid.svelte';

  type Props = {
    data: PageData;
  };

  let { data }: Props = $props();

  const query = createPreloadedQuery(getFoldersQuery);
  const folders = $derived(query.data);
  const folder = $derived(
    folders.find(({ id, path }) => (data.folderId ? id === data.folderId : !!data.path && path === data.path)),
  );
  const parents = $derived(folder ? getFolderParents(folders, folder) : []);
  const children = $derived(getChildFolders(folders, folder?.id ?? null));
  const own = $derived(children.filter(({ isShared, owner }) => !isShared && owner.id === authManager.user.id));
  const shared = $derived(children.filter(({ isShared }) => isShared));
  const managed = $derived(children.filter(({ isShared, owner }) => !isShared && owner.id !== authManager.user.id));

  const onMoveAssets = async () => {
    const ids = assetMultiSelectManager.ownedAssets.map(({ id }) => id);
    if (await moveAssetsToFolder(ids)) {
      timelineManager.removeAssets(ids);
      assetMultiSelectManager.clear();
    }
  };

  let timelineManager = $state<TimelineManager>() as TimelineManager;
  const options = $derived({ folderId: folder?.id });

  const {
    Create,
    Upload,
    UploadPhotos,
    Connect,
    Share,
    Timeline: ShowInTimeline,
    Rename,
    Move,
    Delete,
    Leave,
  } = $derived(getFolderActions($t, folder));
</script>

{#snippet section(title: string, items: typeof folders)}
  {#if items.length > 0}
    <section class="mb-8">
      <Heading size="tiny" tag="h2" class="mb-3">{title}</Heading>
      <FolderGrid {folders} {items} />
    </section>
  {/if}
{/snippet}

<UserPageLayout
  title={folder?.name ?? data.meta.title}
  actions={[Share, ShowInTimeline, UploadPhotos, Upload, Create, Connect, Rename, Move, Delete, Leave]}
>
  {#if folder}
    <nav aria-label={$t('folders')} class="mb-4 flex flex-wrap items-center gap-1 text-sm">
      <a class="hover:underline" href={Route.folders()}>{$t('folders')}</a>
      {#each parents as parent (parent.id)}
        <span aria-hidden="true">/</span>
        <a class="hover:underline" href={Route.folders({ id: parent.id })}>{parent.name}</a>
      {/each}
      <span aria-hidden="true">/</span>
      <Text size="small" fontWeight="medium">{folder.name}</Text>
    </nav>
    {#if folder.isReadOnly && folder.canManage}
      <Text size="small" color="muted" class="mb-4">{$t('folder_read_only')}</Text>
    {/if}
    {#if children.length > 0}
      <div class="mb-6"><FolderGrid {folders} items={children} /></div>
    {/if}
    {#if !folder.canView}
      <Text>{$t('folder_manage_only')}</Text>
    {:else if countFolderAssets(folders, folder) > 0}
      <div class="h-[calc(100vh-220px)] min-h-96">
        {#key folder.id}
          <Timeline enableRouting={true} bind:timelineManager {options} assetInteraction={assetMultiSelectManager} />
        {/key}
      </div>
    {:else if children.length === 0}
      <Text>{$t('folder_empty')}</Text>
    {/if}
  {:else}
    {@render section($t('folder_mine'), own)}
    {@render section($t('folder_shared_with_me'), shared)}
    {@render section($t('folder_managed'), managed)}
    {#if folders.length === 0}
      <Text>{$t('folder_none')}</Text>
    {/if}
  {/if}
</UserPageLayout>

{#if assetMultiSelectManager.selectionActive}
  <div class="fixed inset-s-0 top-0 w-full">
    <AssetSelectControlBar>
      {const Actions = $derived(getAssetBulkActions($t))}
      <CommandPaletteDefaultProvider name={$t('assets')} actions={Object.values(Actions)} />
      <SelectAllAction {timelineManager} assetInteraction={assetMultiSelectManager} />
      <ActionButton action={Actions.AddToAlbum} />
      {#if folder && !folder.isReadOnly && assetMultiSelectManager.ownedAssets.length > 0}
        <IconButton
          icon={mdiFolderMoveOutline}
          shape="round"
          color="secondary"
          variant="ghost"
          aria-label={$t('folder_move_photos')}
          onclick={onMoveAssets}
        />
      {/if}
      <ButtonContextMenu icon={mdiDotsVertical} title={$t('menu')}>
        {#if !folder || folder.permissions.canDownload}
          <DownloadAction menuItem />
        {/if}
        {#if !folder || folder.permissions.canEdit}
          <ActionMenuItem action={Actions.ChangeDate} />
          <ActionMenuItem action={Actions.ChangeDescription} />
          <ActionMenuItem action={Actions.ChangeLocation} />
          <DeleteAssetsAction
            menuItem
            onAssetDelete={(assetIds) => timelineManager.removeAssets(assetIds)}
            onUndoDelete={(assets) => timelineManager.upsertAssets(assets)}
          />
        {/if}
      </ButtonContextMenu>
    </AssetSelectControlBar>
  </div>
{/if}
