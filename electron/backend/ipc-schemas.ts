import { z, ZodError } from 'zod';
import { AppError } from './errors';

/**
 * Runtime validation for every IPC channel that accepts arguments.
 * TypeScript types disappear at runtime, so the wrapper in electron/main.ts checks
 * both the argument count and the shape of each argument before business code runs.
 */

const MAX_PATH = 4096;
const MAX_BRANCH = 1024;

const noNull = (value: string): boolean => !value.includes('\0');

const repoIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/, 'invalid repository id');

const pathSchema = z
  .string()
  .min(1)
  .max(MAX_PATH)
  .refine(noNull, 'path must not contain NUL');

const editablePathSchema = z
  .string()
  .max(MAX_PATH)
  .refine(noNull, 'path must not contain NUL');

const branchSchema = z
  .string()
  .max(MAX_BRANCH)
  .refine(noNull, 'branch name must not contain NUL');

const nonEmptyBranchSchema = branchSchema.min(1);
const taskIdSchema = z.string().min(1).max(256).refine(noNull, 'task id must not contain NUL');
const worktreeIdSchema = z.string().min(1).max(256).refine(noNull, 'worktree id must not contain NUL');
const taskStatusSchema = z.enum(['todo', 'in-progress', 'review', 'completed']);

const taskCreateSchema = z
  .object({
    repoId: repoIdSchema,
    worktreeId: worktreeIdSchema,
    title: z.string().min(1).max(200).refine(noNull, 'title must not contain NUL'),
    description: z.string().max(2000).refine(noNull, 'description must not contain NUL').optional(),
    status: taskStatusSchema.optional(),
  })
  .strict();

const taskUpdateSchema = z
  .object({
    title: z.string().min(1).max(200).refine(noNull, 'title must not contain NUL').optional(),
    description: z.string().max(2000).refine(noNull, 'description must not contain NUL').optional(),
    status: taskStatusSchema.optional(),
  })
  .strict();

const githubRepoNameSchema = z
  .string()
  .trim()
  .min(3)
  .max(200)
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'GitHub repository must use owner/repo')
  .refine(noNull, 'repository name must not contain NUL');

const githubTokenSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(noNull, 'GitHub token must not contain NUL')
  .refine((value) => !/\s/.test(value), 'GitHub token must not contain whitespace');

const githubSyncActionSchema = z.enum(['pull', 'push', 'merge', 'fetch', 'abort-merge']);
const githubSyncOptionsSchema = z.object({ forceWithLease: z.boolean().optional() }).strict();

const worktreeCreateSchema = z
  .object({
    repoId: repoIdSchema,
    mode: z.enum(['existing', 'remote', 'new']),
    branch: branchSchema.optional(),
    remoteBranch: branchSchema.optional(),
    localBranch: branchSchema.optional(),
    newBranch: branchSchema.optional(),
    baseRef: branchSchema.optional(),
    parentDir: pathSchema,
    folderName: z.string().min(1).max(255).refine(noNull, 'folder name must not contain NUL'),
  })
  .strict()
  .superRefine((value, ctx) => {
    const requireField = (field: 'branch' | 'remoteBranch' | 'localBranch' | 'newBranch') => {
      const candidate = value[field];
      if (typeof candidate !== 'string' || !candidate.trim()) {
        ctx.addIssue({ code: 'custom', path: [field], message: `${field} is required for mode '${value.mode}'` });
      }
    };
    if (value.mode === 'existing') requireField('branch');
    if (value.mode === 'remote') {
      requireField('remoteBranch');
      requireField('localBranch');
    }
    if (value.mode === 'new') requireField('newBranch');
  });

const worktreeRemoveSchema = z
  .object({
    repoId: repoIdSchema,
    path: pathSchema,
    force: z.boolean(),
  })
  .strict();

const switchBranchSchema = z
  .object({
    repoId: repoIdSchema,
    worktreePath: pathSchema,
    branch: nonEmptyBranchSchema,
  })
  .strict();

const branchCreateSchema = z
  .object({
    repoId: repoIdSchema,
    name: nonEmptyBranchSchema,
    startRef: branchSchema.optional(),
  })
  .strict();

const branchRemoveSchema = z
  .object({
    repoId: repoIdSchema,
    name: nonEmptyBranchSchema,
    force: z.boolean(),
  })
  .strict();

const branchRenameSchema = z
  .object({
    repoId: repoIdSchema,
    oldName: nonEmptyBranchSchema,
    newName: nonEmptyBranchSchema,
  })
  .strict();

const branchTrackSchema = z
  .object({
    repoId: repoIdSchema,
    remoteRef: nonEmptyBranchSchema,
    localName: nonEmptyBranchSchema,
  })
  .strict();

const settingsUpdateSchema = z
  .object({
    worktreeRoot: editablePathSchema.optional(),
    branchPrefix: z.string().max(512).refine(noNull, 'prefix must not contain NUL').optional(),
    editorCommand: z.string().max(2048).refine(noNull, 'editor command must not contain NUL').optional(),
    terminalType: z.enum(['wt', 'powershell', 'cmd', 'git-bash', 'custom']).optional(),
    terminalCustomCommand: z.string().max(2048).refine(noNull, 'terminal command must not contain NUL').optional(),
    theme: z.enum(['system', 'light', 'dark']).optional(),
    refreshOnStartup: z.boolean().optional(),
    autoRefresh: z.boolean().optional(),
    autoLoadLastRepo: z.boolean().optional(),
  })
  .strict();

const dialogTitleSchema = z.string().max(512).refine(noNull, 'title must not contain NUL').optional();
const dialogDefaultPathSchema = z.string().max(MAX_PATH).refine(noNull, 'path must not contain NUL').optional();

type ArgParser = (args: unknown[], channel: string) => unknown[];

function invalidArgs(channel: string, detail: string): AppError {
  return new AppError(
    'INVALID_IPC_ARGS',
    '请求参数格式不正确，操作已拒绝。',
    `${channel}: ${detail}`,
    '请通过应用界面正常操作；如果问题持续出现，请重新启动 GitTree。',
  );
}

/** Exactly `schemas.length` positional arguments, no type coercion. */
function exact(...schemas: z.ZodTypeAny[]): ArgParser {
  return (args, channel) => {
    if (args.length !== schemas.length) {
      throw invalidArgs(channel, `expected ${schemas.length} argument(s), received ${args.length}`);
    }
    return schemas.map((schema, index) => schema.parse(args[index]));
  };
}

/** Zero to N positional optional arguments (used by native file dialogs). */
function optionalTrailing(...schemas: z.ZodTypeAny[]): ArgParser {
  return (args, channel) => {
    if (args.length > schemas.length) {
      throw invalidArgs(channel, `expected at most ${schemas.length} argument(s), received ${args.length}`);
    }
    return schemas.map((schema, index) => schema.parse(args[index]));
  };
}

const zeroArgs = exact();

/**
 * Channel -> argument validator. Every channel registered through handle() must have
 * an entry here; parseIpcArgs rejects unknown channels instead of passing raw values through.
 */
export const IPC_ARG_PARSERS: Record<string, ArgParser> = {
  'app:bootstrap': zeroArgs,
  'app:check-env': zeroArgs,

  'repo:add-dialog': zeroArgs,
  'repo:add-path': exact(pathSchema),
  'repo:remove': exact(repoIdSchema),
  'repo:relocate-dialog': exact(repoIdSchema),
  'repo:refresh': exact(repoIdSchema),
  'repo:refresh-all': zeroArgs,
  'repo:cancel-queries': zeroArgs,
  'repo:set-last': exact(repoIdSchema.nullable()),

  'worktree:preview': exact(worktreeCreateSchema),
  'worktree:create': exact(worktreeCreateSchema),
  'worktree:remove': exact(worktreeRemoveSchema),
  'worktree:prune': exact(repoIdSchema),
  'worktree:switch-branch': exact(switchBranchSchema),

  'branches:list': exact(repoIdSchema),
  'branches:create': exact(branchCreateSchema),
  'branches:remove': exact(branchRemoveSchema),
  'branches:rename': exact(branchRenameSchema),
  'branches:track': exact(branchTrackSchema),

  'tasks:list': exact(worktreeIdSchema),
  'tasks:create': exact(taskCreateSchema),
  'tasks:update': exact(taskIdSchema, taskUpdateSchema),
  'tasks:status': exact(taskIdSchema, taskStatusSchema),
  'tasks:remove': exact(taskIdSchema),
  'tasks:open': exact(taskIdSchema),
  'tasks:orphans': zeroArgs,
  'tasks:targets': zeroArgs,
  'tasks:reassign': exact(taskIdSchema, repoIdSchema, worktreeIdSchema),
  'tasks:cleanup-queue': zeroArgs,
  'tasks:cleanup-retry': zeroArgs,

  'github:status': zeroArgs,
  'github:connect': exact(githubTokenSchema),
  'github:disconnect': zeroArgs,
  'github:repos': zeroArgs,
  'github:added': zeroArgs,
  'github:repo-add': exact(githubRepoNameSchema),
  'github:repo-remove': exact(githubRepoNameSchema),
  'github:repo-detail': exact(githubRepoNameSchema),
  'github:repo-refresh': exact(githubRepoNameSchema),
  'github:graph': exact(githubRepoNameSchema),
  'github:history': exact(githubRepoNameSchema, z.number().int().min(1).max(60)),
  'github:commit-detail': exact(githubRepoNameSchema, z.string().regex(/^[0-9a-fA-F]{7,40}$/, 'invalid commit sha')),
  'github:local-repos': zeroArgs,
  'github:associations-set': exact(
    githubRepoNameSchema,
    z.array(z.string().trim().min(1).max(200)).max(100),
  ),
  'github:sync-analysis': exact(githubRepoNameSchema),
  'github:sync-preview': exact(
    githubRepoNameSchema,
    repoIdSchema,
    pathSchema,
    githubSyncActionSchema,
    githubSyncOptionsSchema,
  ),
  'github:sync-execute': exact(githubRepoNameSchema, z.string().min(1).max(64)),
  'github:sync-preferences': zeroArgs,
  'github:sync-preferences-set': exact(z.boolean()),

  'logs:list': zeroArgs,
  'logs:clear': zeroArgs,

  'settings:update': exact(settingsUpdateSchema),
  'settings:reset': zeroArgs,

  'dialog:directory': optionalTrailing(dialogTitleSchema, dialogDefaultPathSchema),
  'dialog:file': optionalTrailing(dialogTitleSchema, dialogDefaultPathSchema),

  'system:open-folder': exact(pathSchema),
  'system:open-editor': exact(pathSchema),
  'system:open-terminal': exact(pathSchema),
  'system:copy': exact(z.string().max(1_000_000)),
  'system:join-path': exact(z.string().max(MAX_PATH).refine(noNull), z.string().max(1024).refine(noNull), z.string().max(32)),
};

export const IPC_CHANNELS: readonly string[] = Object.freeze(Object.keys(IPC_ARG_PARSERS));

/** Validate and return sanitized positional arguments for a registered channel. */
export function parseIpcArgs(channel: string, rawArgs: unknown[]): unknown[] {
  if (!Object.prototype.hasOwnProperty.call(IPC_ARG_PARSERS, channel)) {
    throw new AppError(
      'IPC_CHANNEL_NOT_ALLOWED',
      '请求了不受支持的本地接口。',
      channel,
      '请确认应用文件完整；必要时重新安装 GitTree。',
    );
  }
  const parser = IPC_ARG_PARSERS[channel];
  try {
    return parser(Array.isArray(rawArgs) ? rawArgs : [], channel);
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error instanceof ZodError) {
      const detail = error.issues
        .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(argument)'}: ${issue.message}`)
        .join('; ');
      throw new AppError(
        'INVALID_IPC_ARGS',
        '请求参数格式不正确，操作已拒绝。',
        `${channel}: ${detail}`,
        '请通过应用界面正常操作；如果问题持续出现，请重新启动 GitTree。',
      );
    }
    throw invalidArgs(channel, error instanceof Error ? error.message : String(error));
  }
}
