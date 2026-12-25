import AlbumFromFoldersModal from '#lib/modals/AlbumFromFoldersModal.svelte';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

test('makes an album from a folder and its subfolders', async ({ data, api, settle }) => {
  const goa = factory.asset({ originalPath: '/photos/Goa/one.jpg' });
  const beach = factory.asset({ originalPath: '/photos/Goa/Beach/two.jpg' });
  const other = factory.asset({ originalPath: '/photos/Paris/three.jpg' });
  data.addAssets([goa, beach, other]);
  const onClose = vi.fn();

  await render(AlbumFromFoldersModal, { onClose });
  await page.getByRole('button', { name: '/photos' }).click();
  await page.getByRole('checkbox', { name: 'Goa' }).click();
  await page.getByRole('button', { name: 'create' }).click();
  await settle();

  expect(api.createAlbum.calls).toHaveLength(1);
  expect(api.createAlbum).toHaveBeenCalledWith({
    body: { albumName: 'Goa', assetIds: expect.arrayContaining([goa.id, beach.id]) },
  });
  expect(onClose).toHaveBeenCalled();
});
