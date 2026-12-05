/**
 * A throwaway project for file-tool tests (S2; reused by S3, S9, S10 and S11).
 *
 * Layout under one realpath'd temp folder:
 *   <base>/project/    the project root (realpath, like the app's root, §4.4)
 *   <base>/outside/    a sibling the agent must never reach
 *   <base>/home/       FREEVIBE_HOME while the project is open (so freevibeWorkRoot() is <base>/home-work)
 *
 * FREEVIBE_HOME is set on creation and restored on cleanup, so tests never touch the real ~/.freevibe.
 */
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface TempProject {
  /** realpath of the temp folder that holds everything below. */
  readonly base: string;
  /** realpath of the project folder. */
  readonly root: string;
  /** A sibling folder outside the project. */
  readonly outside: string;
  /** FREEVIBE_HOME for the test. */
  readonly home: string;
  /** Absolute path of a project-relative path (`/` separators are fine on every OS). */
  path(rel: string): string;
  /** Writes a file under the project, creating folders. Returns its absolute path. */
  write(rel: string, content: string): Promise<string>;
  /** Writes a file under `outside/`. Returns its absolute path. */
  writeOutside(rel: string, content: string): Promise<string>;
  /** Writes a file under the temp FREEVIBE_HOME. Returns its absolute path. */
  writeHome(rel: string, content: string): Promise<string>;
  /** Creates `rel` (under the project) as a symlink to `target` (absolute or relative to the link). */
  symlink(target: string, rel: string, type?: "file" | "dir" | "junction"): Promise<string>;
  /** Creates `rel` (under the project) as a hard link to the existing absolute `target`. */
  hardLink(target: string, rel: string): Promise<string>;
  mkdir(rel: string): Promise<string>;
  /** Removes everything and restores FREEVIBE_HOME. */
  cleanup(): Promise<void>;
}

const split = (rel: string): string[] => rel.split(/[\\/]/).filter((part) => part.length > 0);

export async function createTempProject(files: Readonly<Record<string, string>> = {}): Promise<TempProject> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "fv-project-")));
  const root = join(base, "project");
  const outside = join(base, "outside");
  const home = join(base, "home");
  await Promise.all([mkdir(root), mkdir(outside), mkdir(home)]);
  const previousHome = process.env.FREEVIBE_HOME;
  process.env.FREEVIBE_HOME = home;

  const under = (folder: string, rel: string): string => join(folder, ...split(rel));
  const writeUnder = async (folder: string, rel: string, content: string): Promise<string> => {
    const target = under(folder, rel);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
    return target;
  };

  const project: TempProject = {
    base,
    root,
    outside,
    home,
    path: (rel) => under(root, rel),
    write: (rel, content) => writeUnder(root, rel, content),
    writeOutside: (rel, content) => writeUnder(outside, rel, content),
    writeHome: (rel, content) => writeUnder(home, rel, content),
    symlink: async (target, rel, type) => {
      const at = under(root, rel);
      await mkdir(dirname(at), { recursive: true });
      await symlink(target, at, type);
      return at;
    },
    hardLink: async (target, rel) => {
      const at = under(root, rel);
      await mkdir(dirname(at), { recursive: true });
      await link(target, at);
      return at;
    },
    mkdir: async (rel) => {
      const at = under(root, rel);
      await mkdir(at, { recursive: true });
      return at;
    },
    cleanup: async () => {
      if (previousHome === undefined) delete process.env.FREEVIBE_HOME;
      else process.env.FREEVIBE_HOME = previousHome;
      await rm(base, { recursive: true, force: true });
    },
  };
  for (const [rel, content] of Object.entries(files)) await project.write(rel, content);
  return project;
}
