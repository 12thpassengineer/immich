<script lang="ts">
  import { createQuery } from '#lib/queries/client.ts';
  import { getHostUsageQuery } from '#lib/queries/server-info.query.ts';
  import { HostProgressName } from '@immich/sdk';
  import { Meter, Text } from '@immich/ui';
  import { t } from 'svelte-i18n';

  const REFRESH_MS = 5000;

  const query = createQuery(() => ({
    ...getHostUsageQuery(),
    refetchInterval: ({ state }) => (state.data?.usage ? REFRESH_MS : false),
  }));
  const usage = $derived(query.data?.usage);
  const progress = $derived(query.data?.progress ?? []);
  const labels = $derived({
    [HostProgressName.Imports]: $t('work_progress_imports'),
    [HostProgressName.Thumbnails]: $t('work_progress_thumbnails'),
    [HostProgressName.Videos]: $t('work_progress_videos'),
  });

  const thresholds = [
    { from: 0.9, className: 'bg-warning' },
    { from: 1, className: 'bg-danger' },
  ];
</script>

{#snippet meter(label: string, percent: number, limitPercent: number)}
  <Meter
    size="tiny"
    class="bg-light-200"
    containerClass="gap-1 leading-6"
    {label}
    valueLabel={$t('resource_usage_value', { values: { percent: Math.round(percent), limit: limitPercent } })}
    value={percent / limitPercent}
    {thresholds}
  />
{/snippet}

{#if usage}
  <section class="flex min-w-52 flex-col gap-2 bg-light-100 px-4 pt-4 text-sm" aria-label={$t('resource_usage')}>
    {@render meter($t('resource_usage_processor'), usage.cpuPercent, usage.cpuLimitPercent)}
    {@render meter($t('resource_usage_memory'), usage.memoryPercent, usage.memoryLimitPercent)}
    {#if usage.graphicsLimitPercent !== null}
      {@render meter($t('resource_usage_graphics'), usage.graphicsPercent, usage.graphicsLimitPercent)}
    {/if}
    {#each progress as { name, total, completed, remaining } (name)}
      <div>
        <Meter
          size="tiny"
          class="bg-light-200"
          containerClass="gap-1 leading-6"
          label={labels[name]}
          valueLabel={`${Math.floor((completed / total) * 100)}%`}
          value={completed / total}
        />
        <Text size="tiny" color="muted">{$t('work_progress_count', { values: { completed, remaining } })}</Text>
      </div>
    {/each}
  </section>
{/if}
