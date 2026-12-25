<script lang="ts">
  import FolderPickerItem from '#lib/modals/FolderPickerItem.svelte';
  import { createQuery } from '#lib/queries/client.ts';
  import { getFoldersQuery } from '#lib/queries/folder.query.ts';
  import { getChildFolders } from '#lib/utils/folder-utils.ts';
  import type { FolderResponseDto } from '@immich/sdk';
  import { FormModal, Text } from '@immich/ui';
  import { mdiFolderMoveOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    title: string;
    isAllowed: (folder: FolderResponseDto) => boolean;
    onClose: (folder?: FolderResponseDto) => void;
  };

  let { title, isAllowed, onClose }: Props = $props();

  const query = createQuery(getFoldersQuery);
  const folders = $derived(query.data ?? []);
  let selected = $state<FolderResponseDto>();
</script>

<FormModal
  icon={mdiFolderMoveOutline}
  {title}
  size="small"
  submitText={$t('folder_move_here')}
  disabled={!selected}
  onClose={() => onClose()}
  onSubmit={() => onClose(selected)}
>
  {#if folders.some((folder) => isAllowed(folder))}
    <ul class="max-h-96 overflow-y-auto">
      {#each getChildFolders(folders, null) as folder (folder.id)}
        <FolderPickerItem
          {folder}
          {folders}
          selectedId={selected?.id}
          {isAllowed}
          onSelect={(value) => (selected = value)}
        />
      {/each}
    </ul>
  {:else}
    <Text>{$t('folder_move_none')}</Text>
  {/if}
</FormModal>
