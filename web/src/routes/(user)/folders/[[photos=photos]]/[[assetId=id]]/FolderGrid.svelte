<script lang="ts">
  import { Route } from '#lib/route.ts';
  import { countFolderAssets } from '#lib/utils/folder-utils.ts';
  import type { FolderResponseDto } from '@immich/sdk';
  import { Icon, Text } from '@immich/ui';
  import { mdiAccountMultiple, mdiFolder } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    folders: FolderResponseDto[];
    items: FolderResponseDto[];
  };

  let { folders, items }: Props = $props();
</script>

<ul class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6">
  {#each items as folder (folder.id)}
    <li>
      <a
        href={Route.folders({ id: folder.id })}
        title={folder.name}
        class="flex h-full items-center gap-3 rounded-2xl border p-3 hover:bg-subtle"
      >
        <Icon icon={mdiFolder} size="40" class="shrink-0 text-primary" />
        <span class="min-w-0 grow">
          <Text fontWeight="medium" class="truncate">{folder.name}</Text>
          <Text size="tiny" color="muted">
            {$t('assets_count', { values: { count: countFolderAssets(folders, folder) } })}
          </Text>
          {#if folder.isShared}
            <Text size="tiny" color="muted" class="truncate">
              {$t('folder_shared_by', { values: { name: folder.owner.name } })}
            </Text>
          {/if}
        </span>
        {#if folder.userCount > 0 && folder.canManage}
          <Icon
            icon={mdiAccountMultiple}
            size="18"
            class="shrink-0 text-gray-500"
            aria-label={$t('folder_shared_count', { values: { count: folder.userCount } })}
          />
        {/if}
      </a>
    </li>
  {/each}
</ul>
