import { getFoldersQuery } from '#lib/queries/folder.query.ts';
import { queryClient } from '#lib/queries/client.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  const [$t] = await Promise.all([getFormatter(), queryClient.query(getFoldersQuery())]);

  return {
    folderId: url.searchParams.get('id'),
    path: url.searchParams.get('path'),
    meta: {
      title: $t('folders'),
    },
  };
}) satisfies PageLoad;
