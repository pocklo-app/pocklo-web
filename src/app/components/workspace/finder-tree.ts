import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import type { Entry, Workspace } from './workspace.component';

interface MoveSelection {
  items: Entry[];
  source: string;
}

export const FINDER_DRAG_TYPE = 'application/x-pocklo-finder';

@Injectable()
export class FinderTree {
  readonly changed = new Subject<ReadonlySet<string> | undefined>();
  readonly newUploads = new Set<string>();
  drag?: MoveSelection & { windowId: number };
  dropTarget?: { id: string; name: string; row: boolean; upload?: boolean; windowId: number };
  clipboard?: MoveSelection;
  editingStructure = false;
  private pinnedByUser = new Map<number, Array<{id: string; name: string}>>();

  pinned(userId: number): Array<{id: string; name: string}> {
    if (!userId) return [];
    if (!this.pinnedByUser.has(userId)) {
      let folders = [];
      try {
        const stored = JSON.parse(localStorage.getItem('pocklo.pinned.' + userId) || '[]');
        if (Array.isArray(stored)) {
          folders = stored.filter(item => typeof item?.id === 'string' && typeof item?.name === 'string').slice(0, 12);
        }
      } catch { /* Local storage may be disabled. */ }
      this.pinnedByUser.set(userId, folders);
    }
    return this.pinnedByUser.get(userId);
  }

  savePinned(userId: number, folders: Array<{id: string; name: string}>) {
    if (!userId) return;
    this.pinnedByUser.set(userId, folders);
    try { localStorage.setItem('pocklo.pinned.' + userId, JSON.stringify(folders)); }
    catch { /* Keep the shortcuts for this session. */ }
  }

  private cache = new Map<string, { data: Workspace; time: number }>();
  private requests = new Map<string, Promise<Workspace>>();

  private key(scope: string, id: string) { return scope + ':' + id; }

  cached(scope: string, id: string) { return this.cache.get(this.key(scope, id)); }

  fetch(scope: string, id: string, read: () => Promise<Workspace>) {
    const key = this.key(scope, id);
    const existing = this.requests.get(key);
    if (existing) return existing;
    const request = read();
    this.requests.set(key, request);
    void request.then(data => {
      if (this.requests.get(key) !== request) return;
      this.requests.delete(key);
      if (!data.resource?.folder) return;
      const listing = { data, time: Date.now() };
      this.cache.set(key, listing);
      this.cache.set(this.key(scope, data.resource.id), listing);
    }, () => {
      if (this.requests.get(key) === request) this.requests.delete(key);
    });
    return request;
  }

  forget(scope: string, id: string) { this.cache.delete(this.key(scope, id)); }

  clearClipboardItems(ids: string[]) {
    if (!this.clipboard) return;
    const items = this.clipboard.items.filter(item => !ids.includes(item.id));
    this.clipboard = items.length ? { ...this.clipboard, items } : undefined;
  }

  invalidate(removed?: ReadonlySet<string>) {
    removed?.forEach(id => this.newUploads.delete(id));
    this.cache.clear();
    this.requests.clear();
    this.changed.next(removed);
  }
}
