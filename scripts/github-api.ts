/**
 * Minimal GitHub REST client shared by the operator scripts that read the
 * Actions API (workflow health and GithubAgent). Keeps repository/token/env
 * resolution, headers, timeout and error formatting in one place.
 */
export const DEFAULT_GITHUB_API_URL = "https://api.github.com";
const API_VERSION = "2022-11-28";
const DEFAULT_USER_AGENT = "jobjade-github-api/1.0";
const TIMEOUT_MS = 15_000;

export interface GitHubApiOptions {
  repository?: string;
  token?: string;
  apiUrl?: string;
  fetchFn?: typeof fetch;
  userAgent?: string;
}

export interface GitHubApi {
  repository: string;
  apiUrl: string;
  url(path: string): string;
  get(path: string): Promise<Response>;
  getJson(path: string): Promise<unknown>;
  error(response: Response, path: string): Error;
}

function apiMessage(response: Response, url: string): string {
  return `GitHub API ${response.status} for ${url.replace(/^https?:\/\/[^/]+/, "")}`;
}

export function createGitHubApi(options: GitHubApiOptions = {}): GitHubApi {
  const repository = (options.repository ?? process.env.GITHUB_REPOSITORY ?? "").trim();
  if (!/^[^/]+\/[^/]+$/.test(repository)) {
    throw new Error("GITHUB_REPOSITORY is required (owner/repo)");
  }
  const token = (options.token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "").trim();
  const apiUrl = (options.apiUrl ?? process.env.GITHUB_API_URL ?? DEFAULT_GITHUB_API_URL).replace(
    /\/+$/,
    "",
  );
  const fetchFn = options.fetchFn ?? fetch;
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": API_VERSION,
    "user-agent": options.userAgent ?? DEFAULT_USER_AGENT,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const url = (path: string) => {
    if (/^https?:\/\//i.test(path)) {
      throw new Error("GitHub API paths must be relative to the configured API URL");
    }
    return `${apiUrl}${path.startsWith("/") ? "" : "/"}${path}`;
  };

  const get = async (path: string): Promise<Response> =>
    fetchFn(url(path), { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });

  const error = (response: Response, path: string): Error =>
    new Error(apiMessage(response, url(path)));

  const getJson = async (path: string): Promise<unknown> => {
    const response = await get(path);
    if (!response.ok) throw error(response, path);
    return await response.json();
  };

  return { repository, apiUrl, url, get, getJson, error };
}
