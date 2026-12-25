<script lang="ts">
  import UserAvatar from '#lib/components/shared-components/UserAvatar.svelte';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import AddUsersModal from '#lib/modals/AddUsersModal.svelte';
  import { createQuery, executeMutation } from '#lib/queries/client.ts';
  import { getFolderUsersQuery, removeFolderUserMutation, setFolderUserMutation } from '#lib/queries/folder.query.ts';
  import type { FolderPermissionsDto, FolderResponseDto, UserResponseDto } from '@immich/sdk';
  import {
    Button,
    Checkbox,
    IconButton,
    Label,
    LoadingSpinner,
    Modal,
    ModalBody,
    Stack,
    Text,
    modalManager,
  } from '@immich/ui';
  import { mdiAccountPlusOutline, mdiClose, mdiShareVariantOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    folder: FolderResponseDto;
    onClose: () => void;
  };

  let { folder, onClose }: Props = $props();

  const viewOnly: FolderPermissionsDto = { canDownload: false, canAdd: false, canEdit: false, canShare: false };

  const query = createQuery(() => getFolderUsersQuery(folder.id));
  const users = $derived(query.data ?? []);
  const switches = $derived(
    [
      { name: 'canDownload' as const, label: $t('folder_can_download') },
      { name: 'canAdd' as const, label: $t('folder_can_add') },
      { name: 'canEdit' as const, label: $t('folder_can_edit') },
      { name: 'canShare' as const, label: $t('folder_can_share') },
    ].filter(({ name }) => name !== 'canAdd' || !folder.isExternal),
  );

  const save = (user: UserResponseDto, permissions: FolderPermissionsDto) =>
    executeMutation(setFolderUserMutation, [{ id: folder.id, userId: user.id, folderPermissionsDto: permissions }]);

  const onAddUsers = async (added: UserResponseDto[]) => {
    for (const user of added) {
      await save(user, viewOnly);
    }
    return true;
  };

  const onAdd = () =>
    modalManager.show(AddUsersModal, {
      excludedUserIds: [folder.owner.id, authManager.user.id, ...users.map(({ user }) => user.id)],
      emptyMessage: $t('folder_share_no_users'),
      onAddUsers,
    });

  const onRemove = (user: UserResponseDto) =>
    executeMutation(removeFolderUserMutation, [{ id: folder.id, userId: user.id }]);
</script>

<Modal icon={mdiShareVariantOutline} title={$t('folder_share_title', { values: { name: folder.name } })} {onClose}>
  <ModalBody>
    <Stack gap={4}>
      <Text size="small" color="muted">{$t('folder_share_description')}</Text>
      {#if query.isPending}
        <LoadingSpinner />
      {/if}
      {#each users as { user, permissions } (user.id)}
        <div class="rounded-xl border p-3">
          <div class="flex items-center gap-3">
            <UserAvatar {user} size="md" />
            <div class="min-w-0 grow">
              <Text fontWeight="medium" class="truncate">{user.name}</Text>
              <Text size="tiny" color="muted">{$t('folder_can_view')}</Text>
            </div>
            <IconButton
              icon={mdiClose}
              variant="ghost"
              color="secondary"
              shape="round"
              aria-label={$t('folder_stop_sharing_with', { values: { name: user.name } })}
              onclick={() => onRemove(user)}
            />
          </div>
          <div class="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {#each switches as { name, label } (name)}
              <div class="flex items-center gap-2">
                <Checkbox
                  id="{user.id}-{name}"
                  size="small"
                  disabled={!folder.permissions[name]}
                  bind:checked={
                    () => permissions[name], (value) => void save(user, { ...permissions, [name]: value === true })
                  }
                />
                <Label for="{user.id}-{name}" size="small">{label}</Label>
              </div>
            {/each}
          </div>
        </div>
      {/each}
      <Button leadingIcon={mdiAccountPlusOutline} color="secondary" onclick={onAdd}>{$t('folder_add_people')}</Button>
    </Stack>
  </ModalBody>
</Modal>
