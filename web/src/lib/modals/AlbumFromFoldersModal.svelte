<script lang="ts">
  import AlbumFolderItem from '#lib/modals/AlbumFolderItem.svelte';
  import { createAlbumsFromFoldersMutation } from '#lib/queries/album.query.ts';
  import { createQuery, executeMutation } from '#lib/queries/client.ts';
  import { getUniqueOriginalPathsQuery } from '#lib/queries/view.query.ts';
  import { getFolderAlbums, getFolderName, withoutUploadFolders } from '#lib/utils/folder-album-utils.ts';
  import { TreeNode } from '#lib/utils/tree-utils.ts';
  import type { AlbumResponseDto } from '@immich/sdk';
  import { Field, FormModal, Input, Stack, Switch, Text } from '@immich/ui';
  import { mdiFolderPlusOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { SvelteSet } from 'svelte/reactivity';

  type Props = {
    onClose: (albums?: AlbumResponseDto[]) => void;
  };

  let { onClose }: Props = $props();

  const query = createQuery(() => ({ ...getUniqueOriginalPathsQuery(), staleTime: 0 }));
  const paths = $derived(withoutUploadFolders(query.data ?? []));
  const tree = $derived.by(() => {
    const root = TreeNode.fromPaths(paths);
    root.collapse();
    return root;
  });

  const selected = new SvelteSet<string>();
  let typedName = $state<string>();
  let isSeparate = $state(false);
  let isBusy = $state(false);
  const suggestedName = $derived(selected.size === 1 ? getFolderName([...selected][0]) : '');
  const albumName = $derived(typedName ?? suggestedName);

  const onSubmit = async () => {
    isBusy = true;
    try {
      const options = { albumName, isSeparate: isSeparate && selected.size > 1 };
      await executeMutation(createAlbumsFromFoldersMutation, getFolderAlbums(paths, [...selected], options), {
        onSuccess: (albums) => onClose(albums),
      });
    } finally {
      isBusy = false;
    }
  };
</script>

<FormModal
  icon={mdiFolderPlusOutline}
  title={$t('album_from_folders')}
  size="medium"
  submitText={$t('create')}
  disabled={selected.size === 0 || isBusy}
  onClose={() => onClose()}
  {onSubmit}
>
  <Stack gap={4}>
    <Text size="small" color="muted">{$t('album_from_folders_description')}</Text>
    {#if paths.length > 0}
      <ul class="max-h-80 overflow-y-auto rounded-xl border p-2">
        {#each tree.children as node (node.path)}
          <AlbumFolderItem {node} {selected} />
        {/each}
      </ul>
    {:else if !query.isPending}
      <Text>{$t('album_from_folders_empty')}</Text>
    {/if}
    {#if selected.size > 1}
      <Field label={$t('one_album_per_folder')}>
        <Switch bind:checked={isSeparate} />
      </Field>
    {/if}
    {#if !isSeparate || selected.size < 2}
      <Field label={$t('album_name')}>
        <Input bind:value={() => albumName, (value) => (typedName = value)} />
      </Field>
    {/if}
  </Stack>
</FormModal>
