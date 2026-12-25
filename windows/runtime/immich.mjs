// Talks to Immich's own server. Photo folders are managed with the admin's sign-in, so the server itself decides
// who may do it.
import path from 'node:path';
import { WINDOWS_EXCLUSIONS, isInside } from './folders.mjs';
import { toForwardSlashes } from './settings.mjs';

const SIGN_IN_LASTS_MS = 30 * 60_000;

export class SignInRequired extends Error {
  code = 'SIGN_IN_REQUIRED';

  constructor() {
    super('Sign in as the admin first.');
  }
}

const toWindowsPath = (value) => path.normalize(value);

// Characters with a meaning in an exclusion pattern stand for themselves inside brackets.
const escapePattern = (value) => value.replaceAll(/[*?[\]{}]/g, '[$&]');

export class ImmichClient {
  #getPort;
  #session;

  constructor(getPort) {
    this.#getPort = getPort;
  }

  get admin() {
    return this.#session && this.#session.until > Date.now() ? this.#session.user : undefined;
  }

  /** The sign-in ends after a while without use. */
  extend() {
    if (this.admin) {
      this.#session.until = Date.now() + SIGN_IN_LASTS_MS;
    }
  }

  /** While Immich is stopped there is no server to sign in to. This opens the settings, but not the photo folders. */
  signInToSettings() {
    this.#session = { until: Date.now() + SIGN_IN_LASTS_MS, user: {} };
    return this.#session.user;
  }

  async #call(method, route, body) {
    const token = this.#session?.token;
    let response;
    try {
      response = await fetch(`http://127.0.0.1:${this.#getPort()}/api${route}`, {
        method,
        headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
        body: body && JSON.stringify(body),
      });
    } catch (error) {
      throw new Error('Immich is not running. Start it and try again.', { cause: error });
    }
    const text = await response.text();
    if (response.ok) {
      return text ? JSON.parse(text) : undefined;
    }
    if (response.status === 401 && token) {
      this.#session = undefined;
      throw new SignInRequired();
    }
    let message = text;
    try {
      message = [JSON.parse(text).message].flat().join('. ');
    } catch {
      // the reply was not JSON
    }
    throw new Error(message || `Immich answered with error ${response.status}.`);
  }

  #callAsAdmin(...args) {
    if (!this.admin?.id) {
      throw new SignInRequired();
    }
    this.extend();
    return this.#call(...args);
  }

  async hasAdmin() {
    const { isInitialized } = await this.#call('GET', '/server/config');
    return isInitialized;
  }

  async createAdmin({ name, email, password }) {
    await this.#call('POST', '/auth/admin-sign-up', { name, email, password });
    return this.signIn({ email, password });
  }

  async signIn({ email, password }) {
    this.#session = undefined;
    const { accessToken, isAdmin, userId, name } = await this.#call('POST', '/auth/login', { email, password });
    this.#session = { token: accessToken, until: Date.now() + SIGN_IN_LASTS_MS, user: { id: userId, name } };
    if (!isAdmin) {
      await this.signOut();
      throw new Error('That account is not an admin. Only the admin can open the settings.');
    }
    return this.#session.user;
  }

  async signOut() {
    const isKnownToServer = this.#session?.token;
    if (isKnownToServer) {
      await this.#call('POST', '/auth/logout').catch(() => {});
    }
    this.#session = undefined;
  }

  async getFolders() {
    const libraries = await this.#callAsAdmin('GET', '/libraries');
    return Promise.all(
      libraries.map(async ({ id, name, importPaths, refreshedAt }) => {
        const { photos, videos, usage } = await this.#callAsAdmin('GET', `/libraries/${id}/statistics`);
        return { id, name, paths: importPaths.map((item) => toWindowsPath(item)), photos, videos, bytes: usage, refreshedAt };
      }),
    );
  }

  /** Shows the photos in a folder from where they are. Nothing is copied. */
  async addFolder(folder, { mediaLocation }) {
    const { id: ownerId } = this.admin ?? {};
    const name = path.basename(folder) || folder;
    const { id, exclusionPatterns } = await this.#callAsAdmin('POST', '/libraries', { ownerId, name });
    const exclusions = [...exclusionPatterns, ...WINDOWS_EXCLUSIONS];
    if (isInside(folder, mediaLocation)) {
      exclusions.push(`${escapePattern(toForwardSlashes(path.resolve(mediaLocation)))}/**`);
    }
    try {
      await this.#callAsAdmin('PUT', `/libraries/${id}`, {
        importPaths: [toForwardSlashes(folder)],
        exclusionPatterns: exclusions,
      });
    } catch (error) {
      await this.#callAsAdmin('DELETE', `/libraries/${id}`);
      throw error;
    }
    await this.scanFolder(id);
    return id;
  }

  async getFolder(id) {
    const { importPaths } = await this.#callAsAdmin('GET', `/libraries/${id}`);
    return importPaths.map((item) => toWindowsPath(item));
  }

  async scanFolder(id) {
    await this.#callAsAdmin('POST', `/libraries/${id}/scan`);
  }

  /** Takes a folder's photos out of Immich. The files stay where they are. */
  async removeFolder(id) {
    await this.#callAsAdmin('DELETE', `/libraries/${id}`);
  }
}
