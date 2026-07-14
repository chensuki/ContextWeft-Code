import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadSkills,
  type LoadSkillsInput,
} from '../../../src/extensions/skills/loader.js';
import { SkillLoadError } from '../../../src/extensions/skills/types.js';

const temporaryDirectories: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'contextweft-skills-'));
  temporaryDirectories.push(dir);
  return dir;
}

/** Writes `<dir>/<name>/SKILL.md` mirroring the SPEC §9.1 layout. */
async function writeSkill(
  skillsDir: string,
  name: string,
  body: string,
): Promise<string> {
  const skillDir = join(skillsDir, name);
  await mkdir(skillDir, { recursive: true });
  const path = join(skillDir, 'SKILL.md');
  await writeFile(path, body, 'utf8');
  return path;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

describe('loadSkills', () => {
  it('loads metadata without exposing every body as active context', async () => {
    const userSkills = await makeTempDir();
    await writeSkill(
      userSkills,
      'review',
      '---\nname: review\ndescription: Review code\n---\nReview workflow body\n',
    );

    const registry = await loadSkills({ userSkills, projectSkills: '' });
    const listed = registry.list();
    expect(listed).toEqual([
      expect.objectContaining({ name: 'review', description: 'Review code' }),
    ]);
    // The listing must be opaque: bodies are only injected per turn.
    expect(JSON.stringify(listed)).not.toContain('Review workflow body');
  });

  it('returns empty registry when neither directory exists', async () => {
    const registry = await loadSkills({ userSkills: '', projectSkills: '' });
    expect(registry.list()).toEqual([]);
  });

  it('requires name and description in frontmatter', async () => {
    const userSkills = await makeTempDir();
    await writeSkill(userSkills, 'review', '---\ndescription: Review\n---\nbody\n');
    await expect(loadSkills({ userSkills, projectSkills: '' })).rejects.toThrow(
      SkillLoadError,
    );
  });

  it('rejects invalid YAML frontmatter without echoing body', async () => {
    const userSkills = await makeTempDir();
    await writeSkill(
      userSkills,
      'review',
      '---\nname: review\n  bad-indent: : :\n---\nReview workflow body\n',
    );
    let thrown: unknown;
    try {
      await loadSkills({ userSkills, projectSkills: '' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SkillLoadError);
    expect(String(thrown)).toContain('review');
    expect(String(thrown)).not.toContain('Review workflow body');
  });

  it('requires directory name to equal frontmatter name', async () => {
    const userSkills = await makeTempDir();
    await writeSkill(userSkills, 'review', '---\nname: other\ndescription: Other\n---\nbody\n');
    let thrown: unknown;
    try {
      await loadSkills({ userSkills, projectSkills: '' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SkillLoadError);
    expect(String(thrown)).toContain('review');
  });

  it('rejects a name outside the identifier grammar', async () => {
    const userSkills = await makeTempDir();
    await writeSkill(
      userSkills,
      'review',
      '---\nname: Bad Name!\ndescription: Bad\n---\nbody\n',
    );
    await expect(loadSkills({ userSkills, projectSkills: '' })).rejects.toThrow(
      SkillLoadError,
    );
  });

  it('rejects a description longer than 500 characters', async () => {
    const userSkills = await makeTempDir();
    const longDescription = 'd'.repeat(501);
    await writeSkill(
      userSkills,
      'review',
      `---\nname: review\ndescription: ${longDescription}\n---\nbody\n`,
    );
    await expect(loadSkills({ userSkills, projectSkills: '' })).rejects.toThrow(
      SkillLoadError,
    );
  });

  it('accepts a description of exactly 500 characters', async () => {
    const userSkills = await makeTempDir();
    const exactDescription = 'd'.repeat(500);
    await writeSkill(
      userSkills,
      'review',
      `---\nname: review\ndescription: ${exactDescription}\n---\nbody\n`,
    );
    const registry = await loadSkills({ userSkills, projectSkills: '' });
    expect(registry.list()).toHaveLength(1);
  });

  it('rejects a body larger than 64KiB', async () => {
    const userSkills = await makeTempDir();
    const oversized = 'a'.repeat(64 * 1024 + 1);
    await writeSkill(
      userSkills,
      'review',
      `---\nname: review\ndescription: Review\n---\n${oversized}\n`,
    );
    await expect(loadSkills({ userSkills, projectSkills: '' })).rejects.toThrow(
      SkillLoadError,
    );
  });

  it('rejects a file containing a NUL byte', async () => {
    const userSkills = await makeTempDir();
    const skillDir = join(userSkills, 'review');
    await mkdir(skillDir, { recursive: true });
    // Write raw bytes including NUL so the fatal UTF-8 decoder must reject it.
    await writeFile(join(skillDir, 'SKILL.md'), Buffer.from('---\nname: review\ndescription: R\n---\nbody\x00\n'));
    await expect(loadSkills({ userSkills, projectSkills: '' })).rejects.toThrow(
      SkillLoadError,
    );
  });

  it('rejects duplicate names within the same level', async () => {
    const userSkills = await makeTempDir();
    await writeSkill(userSkills, 'review', '---\nname: shared\ndescription: First\n---\nbody\n');
    await writeSkill(userSkills, 'audit', '---\nname: shared\ndescription: Second\n---\nbody\n');
    await expect(loadSkills({ userSkills, projectSkills: '' })).rejects.toThrow(
      SkillLoadError,
    );
  });

  it('project level overrides user level for the same skill name', async () => {
    const userSkills = await makeTempDir();
    const projectSkills = await makeTempDir();
    await writeSkill(
      userSkills,
      'review',
      '---\nname: review\ndescription: User\n---\nUser body\n',
    );
    await writeSkill(
      projectSkills,
      'review',
      '---\nname: review\ndescription: Project\n---\nProject body\n',
    );

    const registry = await loadSkills({ userSkills, projectSkills });
    const review = registry.get('review');
    expect(review?.description).toBe('Project');
    expect(review?.body).toContain('Project body');
  });

  it('exposes a body accessor for activated skills only', async () => {
    const userSkills = await makeTempDir();
    await writeSkill(
      userSkills,
      'review',
      '---\nname: review\ndescription: Review\n---\nReview workflow body\n',
    );
    const registry = await loadSkills({ userSkills, projectSkills: '' });
    const review = registry.get('review');
    expect(review?.body).toContain('Review workflow body');
    expect(review?.root).toBe(join(userSkills, 'review'));
  });

  it('get returns undefined for an unknown skill', async () => {
    const registry = await loadSkills({ userSkills: '', projectSkills: '' });
    expect(registry.get('does-not-exist')).toBeUndefined();
  });

  it('treats a missing SKILL.md inside a skill directory as an error', async () => {
    const userSkills = await makeTempDir();
    const skillDir = join(userSkills, 'review');
    // Create the directory but no SKILL.md inside it.
    await mkdir(skillDir, { recursive: true });
    await expect(loadSkills({ userSkills, projectSkills: '' })).rejects.toThrow(
      SkillLoadError,
    );
  });

  it('ignores non-directory entries in the skills folder', async () => {
    const userSkills = await makeTempDir();
    // A stray file at the top level is not a skill directory.
    await writeFile(join(userSkills, 'README.md'), 'not a skill\n', 'utf8');
    const registry = await loadSkills({ userSkills, projectSkills: '' });
    expect(registry.list()).toEqual([]);
  });

  it('does not mutate the input object', async () => {
    const userSkills = await makeTempDir();
    await writeSkill(
      userSkills,
      'review',
      '---\nname: review\ndescription: Review\n---\nbody\n',
    );
    const input: LoadSkillsInput = { userSkills, projectSkills: '' };
    const snapshot: LoadSkillsInput = { ...input };
    await loadSkills(input);
    expect(input).toEqual(snapshot);
  });
});
