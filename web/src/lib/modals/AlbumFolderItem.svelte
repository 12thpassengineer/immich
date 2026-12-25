<script lang="ts">
  import AlbumFolderItem from '#lib/modals/AlbumFolderItem.svelte';
  import type { TreeNode } from '#lib/utils/tree-utils.ts';
  import { Checkbox, Icon } from '@immich/ui';
  import { mdiChevronDown, mdiChevronRight, mdiFolderOutline } from '@mdi/js';
  import type { SvelteSet } from 'svelte/reactivity';

  type Props = {
    node: TreeNode;
    selected: SvelteSet<string>;
    isIncluded?: boolean;
  };

  let { node, selected, isIncluded = false }: Props = $props();

  let isOpen = $state(false);
  const isChecked = $derived(isIncluded || selected.has(node.path));
  const id = $props.id();

  const onChange = (value: boolean) => {
    if (value) {
      for (const path of selected) {
        if (path.startsWith(`${node.path}/`)) {
          selected.delete(path);
        }
      }
      selected.add(node.path);
    } else {
      selected.delete(node.path);
    }
  };
</script>

<li>
  <div class="flex items-center gap-2 rounded-lg px-1 py-1.5 hover:bg-subtle">
    <button
      type="button"
      class="size-5 shrink-0 text-gray-500"
      class:invisible={node.size === 0}
      aria-label={node.value}
      aria-expanded={isOpen}
      onclick={() => (isOpen = !isOpen)}
    >
      <Icon icon={isOpen ? mdiChevronDown : mdiChevronRight} size="20" />
    </button>
    <Checkbox {id} size="small" disabled={isIncluded} bind:checked={() => isChecked, onChange} />
    <label for={id} class="flex min-w-0 grow items-center gap-2 text-sm" title={node.path}>
      <Icon icon={mdiFolderOutline} size="20" class="shrink-0 text-gray-500" />
      <span class="truncate">{node.value}</span>
    </label>
  </div>
  {#if isOpen}
    <ul class="ps-6">
      {#each node.children as child (child.path)}
        <AlbumFolderItem node={child} {selected} isIncluded={isChecked} />
      {/each}
    </ul>
  {/if}
</li>
