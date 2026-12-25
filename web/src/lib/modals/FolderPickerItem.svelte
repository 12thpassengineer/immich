<script lang="ts">
  import FolderPickerItem from '#lib/modals/FolderPickerItem.svelte';
  import { getChildFolders } from '#lib/utils/folder-utils.ts';
  import type { FolderResponseDto } from '@immich/sdk';
  import { Icon, ListButton, Text } from '@immich/ui';
  import { mdiChevronDown, mdiChevronRight, mdiFolderOutline } from '@mdi/js';

  type Props = {
    folder: FolderResponseDto;
    folders: FolderResponseDto[];
    selectedId?: string | null;
    isAllowed: (folder: FolderResponseDto) => boolean;
    onSelect: (folder: FolderResponseDto) => void;
  };

  let { folder, folders, selectedId, isAllowed, onSelect }: Props = $props();

  let isOpen = $state(false);
  const children = $derived(getChildFolders(folders, folder.id));
</script>

<li>
  <div class="flex items-center gap-1">
    <button
      type="button"
      class="size-6 shrink-0 text-gray-500"
      class:invisible={children.length === 0}
      aria-label={folder.name}
      aria-expanded={isOpen}
      onclick={() => (isOpen = !isOpen)}
    >
      <Icon icon={isOpen ? mdiChevronDown : mdiChevronRight} size="20" />
    </button>
    <div class="min-w-0 grow">
      <ListButton selected={selectedId === folder.id} disabled={!isAllowed(folder)} onclick={() => onSelect(folder)}>
        <Icon icon={mdiFolderOutline} size="20" class="shrink-0" />
        <Text size="small" class="truncate">{folder.name}</Text>
      </ListButton>
    </div>
  </div>
  {#if isOpen}
    <ul class="ps-6">
      {#each children as child (child.id)}
        <FolderPickerItem folder={child} {folders} {selectedId} {isAllowed} {onSelect} />
      {/each}
    </ul>
  {/if}
</li>
