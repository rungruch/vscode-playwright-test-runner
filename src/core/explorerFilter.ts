import * as path from 'path';
import { ExplorerNode, ExplorerTestNode } from './explorerTree';

interface SearchTerm { value: string; tag: boolean; exclude: boolean }
export interface ExplorerProjection { nodes: ExplorerNode[]; matching: number; total: number }

function searchTerms(query: string): SearchTerm[] {
  const terms: SearchTerm[] = [];
  const tokens = query.match(/!?@?(?:"[^"]*(?:"|$)|[^\s"]+)/g) ?? [];
  for (let token of tokens) {
    const exclude = token.startsWith('!');
    if (exclude) { token = token.slice(1); }
    const tag = token.startsWith('@');
    if (tag) { token = token.slice(1); }
    const value = token.replace(/^"|"$/g, '').toLowerCase();
    if (value) { terms.push({ value: tag ? `@${value}` : value, tag, exclude }); }
  }
  return terms;
}

interface SearchEntry {
  text: string;
  tags: Set<string>;
}

interface InventorySearch {
  workspace: string;
  total: number;
  queries: Map<string, ExplorerProjection>;
  entries?: Map<ExplorerTestNode, SearchEntry>;
}

function countTests(nodes: ExplorerNode[]): number {
  let count = 0;
  for (const node of nodes) {
    count += node.kind === 'test' ? 1 : countTests(node.children);
  }
  return count;
}

/** Index immutable inventory data lazily. Most workspaces open without a query. */
function indexTests(nodes: ExplorerNode[], workspace: string): Map<ExplorerTestNode, SearchEntry> {
  const entries = new Map<ExplorerTestNode, SearchEntry>();
  const paths = new Map<string, string>();
  function visit(node: ExplorerNode, parents: string, inheritedFile?: string): void {
    const file = (node.kind !== 'folder' ? node.selection?.file : undefined) ?? inheritedFile;
    if (node.kind !== 'test') {
      const prefix = node.kind === 'suite' ? `${parents}${node.label}\n` : parents;
      for (const child of node.children) { visit(child, prefix, file); }
      return;
    }
    if (file && !paths.has(file)) {
      paths.set(file, path.relative(workspace, file).replaceAll('\\', '/').toLowerCase());
    }
    const titles = (parents + node.label).toLowerCase();
    const tags = new Set(node.tags.map((tag) => tag.toLowerCase()));
    // Older reporters only expose tags in the suite or test title.
    if (titles.includes('@')) {
      for (const match of titles.matchAll(/(?:^|\s)(@\S+)/g)) { tags.add(match[1]); }
    }
    entries.set(node, { text: `${titles}\n${file ? paths.get(file) : ''}`, tags });
  }
  for (const node of nodes) { visit(node, ''); }
  return entries;
}

export class ExplorerFilter {
  private readonly snapshots = new WeakMap<ExplorerNode[], InventorySearch>();

  project(nodes: ExplorerNode[], query: string, workspace: string): ExplorerProjection {
    let snapshot = this.snapshots.get(nodes);
    if (!snapshot || snapshot.workspace !== workspace) {
      snapshot = { workspace, total: countTests(nodes), queries: new Map() };
      this.snapshots.set(nodes, snapshot);
    }
    const { total, queries } = snapshot;
    const cached = queries.get(query);
    if (cached) { return cached; }
    const terms = searchTerms(query);
    const projection = terms.length ? filterNodes(nodes, terms, total, snapshot.entries ??= indexTests(nodes, workspace))
      : { nodes, matching: total, total };
    if (queries.size >= 20) { queries.delete(queries.keys().next().value!); }
    queries.set(query, projection);
    return projection;
  }
}

function filterNodes(nodes: ExplorerNode[], terms: SearchTerm[], total: number,
  entries: Map<ExplorerTestNode, SearchEntry>): ExplorerProjection {
  let matching = 0;
  function visit(nodes: ExplorerNode[]): ExplorerNode[] {
    const retained: ExplorerNode[] = [];
    for (const node of nodes) {
      if (node.kind === 'test') {
        const { text, tags } = entries.get(node)!;
        if (terms.every((term) => term.exclude !== (term.tag ? tags.has(term.value) : text.includes(term.value)))) {
          retained.push(node);
          matching++;
        }
      } else {
        const children = visit(node.children);
        if (children.length) {
          // Only the displayed children change. Run still uses the complete selection.
          retained.push(node.kind === 'folder' ? { ...node, children } : { ...node, children: children as ExplorerTestNode[] });
        }
      }
    }
    return retained;
  }
  const filtered = visit(nodes);
  return { nodes: filtered, matching, total };
}
