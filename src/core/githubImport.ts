import type { GeneratedFile } from './types.js';

const EXT_TO_LANG: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  py: 'python',
  sql: 'sql',
  go: 'go',
  rs: 'rust',
  html: 'html',
  css: 'css',
  sh: 'bash',
  json: 'json',
  md: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
};

function inferLanguageFromPath(filePath: string): string {
  const base = filePath.split('/').pop() ?? '';
  if (base.toLowerCase() === 'dockerfile') return 'dockerfile';
  const ext = base.split('.').pop()?.toLowerCase() ?? '';
  return EXT_TO_LANG[ext] ?? 'text';
}

function isSupportedCodePath(filePath: string): boolean {
  const base = filePath.split('/').pop() ?? '';
  if (base.toLowerCase() === 'dockerfile') return true;
  const ext = base.split('.').pop()?.toLowerCase() ?? '';
  return ext in EXT_TO_LANG && !filePath.includes('package-lock.json');
}

export function parseGitHubInput(input: string): {
  owner: string;
  repo: string;
  ref?: string;
  filePath?: string;
} | null {
  const trimmed = input.trim();
  // Shorthand owner/repo
  const shortMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);
  if (shortMatch) {
    return { owner: shortMatch[1], repo: shortMatch[2] };
  }

  // Full URL: https://github.com/owner/repo(/blob/ref/path)
  try {
    const url = new URL(trimmed);
    if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') return null;
    const parts = url.pathname.replace(/^\/+|\/+$/g, '').split('/');
    if (parts.length < 2) return null;
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/, '');
    if (parts[2] === 'blob' && parts.length >= 5) {
      return {
        owner,
        repo,
        ref: parts[3],
        filePath: parts.slice(4).join('/'),
      };
    }
    return { owner, repo };
  } catch {
    return null;
  }
}

async function fetchGitHubJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'CodeOnly-AI-Importer',
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`GitHub API error (${res.status}): ${body.slice(0, 180)}`);
  }
  return (await res.json()) as T;
}

function decodeBase64Utf8(base64: string): string {
  const clean = base64.replace(/\s+/g, '');
  if (typeof atob === 'function' && typeof TextDecoder !== 'undefined') {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }
  return Buffer.from(clean, 'base64').toString('utf8');
}

export async function importFromGitHub(urlOrSlug: string, maxFiles = 8): Promise<{
  repo: string;
  files: GeneratedFile[];
}> {
  const parsed = parseGitHubInput(urlOrSlug);
  if (!parsed) {
    throw new Error('Provide a valid GitHub URL (e.g. https://github.com/owner/repo) or owner/repo.');
  }

  const { owner, repo, ref, filePath } = parsed;

  if (filePath) {
    const queryRef = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    const item = await fetchGitHubJson<{
      name: string;
      path: string;
      content?: string;
      encoding?: string;
    }>(`https://api.github.com/repos/${owner}/${repo}/contents/${filePath}${queryRef}`);

    if (!item.content || item.encoding !== 'base64') {
      throw new Error(`Unable to decode file content for ${filePath}`);
    }
    const decoded = decodeBase64Utf8(item.content);
    return {
      repo: `${owner}/${repo}`,
      files: [
        {
          filename: item.path,
          language: inferLanguageFromPath(item.path),
          content: decoded,
        },
      ],
    };
  }

  const repoMeta = await fetchGitHubJson<{ default_branch: string }>(
    `https://api.github.com/repos/${owner}/${repo}`
  );
  const branch = ref || repoMeta.default_branch || 'main';

  const treeData = await fetchGitHubJson<{
    tree: Array<{ path: string; type: string; size?: number }>;
  }>(`https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);

  const candidates = treeData.tree
    .filter(
      (entry) =>
        entry.type === 'blob' &&
        (entry.size ?? 0) > 0 &&
        (entry.size ?? 0) <= 60_000 &&
        isSupportedCodePath(entry.path) &&
        !entry.path.startsWith('node_modules/') &&
        !entry.path.startsWith('dist/')
    )
    .sort((a, b) => {
      const score = (p: string) =>
        /^(src|app|lib|server|client)\//.test(p) ? 0 : p.includes('/') ? 1 : 2;
      return score(a.path) - score(b.path);
    })
    .slice(0, maxFiles);

  if (candidates.length === 0) {
    throw new Error(`No supported code files found in ${owner}/${repo}.`);
  }

  const files = await Promise.all(
    candidates.map(async (item) => {
      const fileData = await fetchGitHubJson<{ content?: string; encoding?: string }>(
        `https://api.github.com/repos/${owner}/${repo}/contents/${item.path}?ref=${encodeURIComponent(branch)}`
      );
      const content =
        fileData.content && fileData.encoding === 'base64'
          ? decodeBase64Utf8(fileData.content)
          : '';
      return {
        filename: item.path,
        language: inferLanguageFromPath(item.path),
        content,
      };
    })
  );

  return {
    repo: `${owner}/${repo}`,
    files: files.filter((f) => f.content.length > 0),
  };
}
