<script lang="ts">
  import { Field, FormModal, Input } from '@immich/ui';
  import { mdiFolderOutline } from '@mdi/js';
  import { untrack } from 'svelte';
  import { t } from 'svelte-i18n';

  type Props = {
    title: string;
    name?: string;
    onClose: (name?: string) => void;
  };

  let { title, name = '', onClose }: Props = $props();

  let value = $state(untrack(() => name));
  const trimmed = $derived(value.trim());
</script>

<FormModal
  icon={mdiFolderOutline}
  {title}
  size="small"
  submitText={$t('save')}
  disabled={!trimmed || /[\\/]/.test(trimmed)}
  onClose={() => onClose()}
  onSubmit={() => onClose(trimmed)}
>
  <Field label={$t('name')}>
    <Input bind:value />
  </Field>
</FormModal>
