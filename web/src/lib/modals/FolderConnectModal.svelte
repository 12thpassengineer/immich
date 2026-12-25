<script lang="ts">
  import { connectFolder } from '#lib/queries/folder.query.ts';
  import { Alert, Field, FormModal, Input, Stack, Text } from '@immich/ui';
  import { mdiFolderSyncOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    onClose: (isConnected?: boolean) => void;
  };

  let { onClose }: Props = $props();

  let path = $state('');
  let problem = $state('');
  let isBusy = $state(false);

  const onSubmit = async () => {
    isBusy = true;
    problem = '';
    try {
      problem = (await connectFolder(path)) ?? '';
      if (!problem) {
        onClose(true);
      }
    } catch {
      problem = $t('errors.unable_to_change_folder');
    } finally {
      isBusy = false;
    }
  };
</script>

<FormModal
  icon={mdiFolderSyncOutline}
  title={$t('folder_connect')}
  size="small"
  submitText={$t('folder_connect')}
  disabled={!path.trim() || isBusy}
  onClose={() => onClose()}
  {onSubmit}
>
  <Stack gap={4}>
    <Text size="small" color="muted">{$t('folder_connect_description')}</Text>
    <Field label={$t('folder_connect_path')}>
      <Input bind:value={path} placeholder="D:\Photos" />
    </Field>
    {#if problem}
      <Alert color="danger" title={problem} />
    {/if}
  </Stack>
</FormModal>
