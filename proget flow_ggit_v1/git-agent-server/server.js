/**
 * Git Agent Server
 *
 * A standalone lightweight Express server that exposes REST endpoints
 * for common Git operations. Designed to run as a separate process and
 * be consumed by the main ProjectFlow application.
 */

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 4000;

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

app.use(cors());
app.use(express.json());

// Request logger
app.use((req, _res, next) => {
  const ts = new Date().toISOString();
  console.log(`[${ts}] ${req.method} ${req.originalUrl}`);
  next();
});

// ---------------------------------------------------------------------------
// Input Sanitization Helpers
// ---------------------------------------------------------------------------

/**
 * Characters / sequences that must never appear in user-supplied values that
 * end up in shell commands.
 */
const DANGEROUS_PATTERNS = /[;|&`$(){}!<>'"~\n\r]/;

/**
 * Validate and normalise a repository path.
 * - Must be an absolute path
 * - Must not contain shell meta-characters
 * - Must exist on disk and contain a `.git` directory (or be a bare repo)
 */
function validateRepoPath(repoPath) {
  if (!repoPath || typeof repoPath !== 'string') {
    throw new Error('repoPath is required and must be a non-empty string.');
  }

  const resolved = path.resolve(repoPath.trim());

  if (DANGEROUS_PATTERNS.test(resolved)) {
    throw new Error('repoPath contains invalid characters.');
  }

  if (!path.isAbsolute(resolved)) {
    throw new Error('repoPath must be an absolute path.');
  }

  // Auto-create directory if it doesn't exist
  if (!fs.existsSync(resolved)) {
    try {
      fs.mkdirSync(resolved, { recursive: true });
    } catch (err) {
      throw new Error(`Failed to create repository directory: ${err.message}`);
    }
  }

  // Auto-initialize Git repository with main and develop branches if not present
  const gitDir = path.join(resolved, '.git');
  if (!fs.existsSync(gitDir)) {
    try {
      console.log(`Initializing empty Git repository at ${resolved}...`);
      execSync('git init', { cwd: resolved, stdio: 'ignore' });
      console.log('  git init completed.');
      
      // Configure local user info if not set globally
      try {
        execSync('git config --get user.name', { cwd: resolved });
      } catch (e) {
        execSync('git config user.name "ProjectFlow"', { cwd: resolved, stdio: 'ignore' });
      }
      try {
        execSync('git config --get user.email', { cwd: resolved });
      } catch (e) {
        execSync('git config user.email "bot@projectflow.local"', { cwd: resolved, stdio: 'ignore' });
      }
      console.log('  git user config set.');
      
      // Create initial README
      fs.writeFileSync(path.join(resolved, 'README.md'), '# Project Repository\nAuto-created by ProjectFlow Git Agent.');
      execSync('git add README.md', { cwd: resolved, stdio: 'ignore' });
      execSync('git commit -m "Initial commit"', { cwd: resolved, stdio: 'ignore' });
      console.log('  git initial commit created.');
      
      // Rename branch to main
      try {
        execSync('git branch -M main', { cwd: resolved, stdio: 'ignore' });
        console.log('  git renamed branch to main.');
      } catch (e) {
        console.warn('  warning: failed to rename branch to main:', e.message);
      }

      // Create develop branch
      execSync('git checkout -b develop', { cwd: resolved, stdio: 'ignore' });
      console.log(`Successfully initialized repository with 'main' and 'develop' branches at ${resolved}`);
    } catch (err) {
      console.error('Error auto-creating Git directory:', err);
      throw new Error(`Failed to initialize git repository: ${err.message}`);
    }
  }

  return resolved;
}

/**
 * Validate a branch name.
 * Follows a conservative allowlist: alphanumeric, hyphens, underscores,
 * slashes, and dots. Must not start with a dot or hyphen.
 */
function validateBranchName(name) {
  if (!name || typeof name !== 'string') {
    throw new Error('branchName is required and must be a non-empty string.');
  }

  const trimmed = name.trim();

  if (trimmed.length === 0 || trimmed.length > 255) {
    throw new Error('branchName must be between 1 and 255 characters.');
  }

  if (DANGEROUS_PATTERNS.test(trimmed)) {
    throw new Error('branchName contains invalid characters.');
  }

  // Conservative allowlist
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._\-/]*$/.test(trimmed)) {
    throw new Error(
      'branchName must start with an alphanumeric character and contain only ' +
      'alphanumeric characters, dots, hyphens, underscores, or forward slashes.'
    );
  }

  // Disallow consecutive dots (path traversal) and trailing .lock
  if (trimmed.includes('..') || trimmed.endsWith('.lock')) {
    throw new Error('branchName must not contain ".." or end with ".lock".');
  }

  return trimmed;
}

/**
 * Run a git command inside a given repo directory and return trimmed stdout.
 */
function git(repoPath, args) {
  const cmd = `git ${args}`;
  console.log(`  -> exec: ${cmd}  (cwd: ${repoPath})`);
  const output = execSync(cmd, {
    cwd: repoPath,
    encoding: 'utf-8',
    timeout: 30_000,          // 30 s safety net
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return (output || '').trim();
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

// ---- Health ---------------------------------------------------------------
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ---- POST /create-branch --------------------------------------------------
app.post('/create-branch', (req, res) => {
  try {
    const { repoPath, branchName } = req.body;
    const repo = validateRepoPath(repoPath);
    const branch = validateBranchName(branchName);

    // Determine the default branch (main or master)
    let defaultBranch;
    try {
      defaultBranch = git(repo, 'symbolic-ref refs/remotes/origin/HEAD --short').replace('origin/', '');
    } catch {
      // Fallback: check if main exists, else master
      const localBranches = git(repo, 'branch --list').split('\n').map(b => b.replace('*', '').trim());
      if (localBranches.includes('main')) {
        defaultBranch = 'main';
      } else if (localBranches.includes('master')) {
        defaultBranch = 'master';
      } else {
        // Use whatever the current branch is
        defaultBranch = git(repo, 'rev-parse --abbrev-ref HEAD');
      }
    }

    // Checkout the default branch first, then create the new branch
    git(repo, `checkout ${defaultBranch}`);
    git(repo, `checkout -b ${branch}`);

    const commit = git(repo, 'rev-parse --short HEAD');

    console.log(`  ✓ Branch created: ${branch} (from ${defaultBranch} @ ${commit})`);

    res.json({
      success: true,
      branch,
      commit,
      message: `Branch '${branch}' created from '${defaultBranch}' at commit ${commit}.`,
    });
  } catch (err) {
    console.error(`  ✗ create-branch error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  }
});

// ---- GET /repo-info -------------------------------------------------------
app.get('/repo-info', (req, res) => {
  try {
    const repo = validateRepoPath(req.query.repoPath);

    const currentBranch = git(repo, 'rev-parse --abbrev-ref HEAD');

    const branchesRaw = git(repo, 'branch --list');
    const branches = branchesRaw
      ? branchesRaw.split('\n').map(b => b.replace('*', '').trim()).filter(Boolean)
      : [];

    // Parse status
    const statusRaw = git(repo, 'status --porcelain');
    const modified = [];
    const untracked = [];
    const staged = [];

    if (statusRaw) {
      for (const line of statusRaw.split('\n')) {
        if (!line) continue;
        const index = line[0];
        const worktree = line[1];
        const file = line.slice(3);

        if (index === '?' && worktree === '?') {
          untracked.push(file);
        } else {
          if (index !== ' ' && index !== '?') staged.push(file);
          if (worktree === 'M' || worktree === 'D') modified.push(file);
        }
      }
    }

    // Remote URL (best-effort)
    let remoteUrl = null;
    try {
      remoteUrl = git(repo, 'remote get-url origin');
    } catch {
      // No remote configured — that's fine
    }

    // Fetch tags (best-effort)
    let tags = [];
    try {
      const tagsRaw = git(repo, 'tag -n');
      if (tagsRaw) {
        tags = tagsRaw.split('\n').map(t => {
          const trimmedLine = t.trim();
          if (!trimmedLine) return null;
          const firstSpace = trimmedLine.indexOf(' ');
          if (firstSpace === -1) return { name: trimmedLine, message: '' };
          return { name: trimmedLine.slice(0, firstSpace).trim(), message: trimmedLine.slice(firstSpace).trim() };
        }).filter(Boolean);
      }
    } catch (tagErr) {
      // No tags or not a git repo
    }

    res.json({
      currentBranch,
      branches,
      status: {
        clean: modified.length === 0 && untracked.length === 0 && staged.length === 0,
        modified,
        untracked,
        staged,
      },
      remoteUrl,
      tags
    });
  } catch (err) {
    console.error(`  ✗ repo-info error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  }
});

// ---- GET /commits ---------------------------------------------------------
app.get('/commits', (req, res) => {
  try {
    const repo = validateRepoPath(req.query.repoPath);

    let limit = parseInt(req.query.limit, 10);
    if (isNaN(limit) || limit < 1) limit = 50;
    if (limit > 500) limit = 500;

    let branchArg = '';
    if (req.query.branch) {
      // Validate branch name to prevent injection
      const branch = validateBranchName(req.query.branch);
      branchArg = ` ${branch}`;
    }

    // Using a delimiter that won't appear in normal commit data
    const SEP = '---GIT_LOG_SEP---';
    const FIELD = '---F---';
    const format = `${FIELD}%H${FIELD}%h${FIELD}%an${FIELD}%aI${FIELD}%s${SEP}`;

    const raw = git(repo, `log --format="${format}" -n ${limit}${branchArg}`);

    const commits = [];
    if (raw) {
      const entries = raw.split(SEP).filter(Boolean);
      for (const entry of entries) {
        const parts = entry.split(FIELD).filter(Boolean);
        if (parts.length >= 5) {
          commits.push({
            hash: parts[0],
            shortHash: parts[1],
            author: parts[2],
            date: parts[3],
            message: parts[4],
          });
        }
      }
    }

    res.json(commits);
  } catch (err) {
    console.error(`  ✗ commits error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  }
});

// ---- GET /branches --------------------------------------------------------
app.get('/branches', (req, res) => {
  try {
    const repo = validateRepoPath(req.query.repoPath);

    const raw = git(repo, 'branch --list --format="%(refname:short)|||%(objectname:short)|||%(authorname)|||%(creatordate:iso8601)|||%(subject)"');

    const branches = [];
    if (raw) {
      for (const line of raw.split('\n')) {
        if (!line) continue;
        const parts = line.split('|||');
        if (parts.length >= 5) {
          branches.push({
            name: parts[0],
            lastCommitHash: parts[1],
            lastCommitAuthor: parts[2],
            lastCommitDate: parts[3],
            lastCommitMessage: parts[4],
          });
        }
      }
    }

    // Mark the current branch
    const current = git(repo, 'rev-parse --abbrev-ref HEAD');
    for (const b of branches) {
      b.isCurrent = b.name === current;
    }

    res.json(branches);
  } catch (err) {
    console.error(`  ✗ branches error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  }
});

// ---- GET /diff ------------------------------------------------------------
app.get('/diff', (req, res) => {
  try {
    const repo = validateRepoPath(req.query.repoPath);
    const { commit, file } = req.query;

    let diff = '';
    try {
      let cmd = 'diff';
      if (commit) {
        if (!/^[a-fA-F0-9]{7,40}$/.test(commit)) {
          throw new Error('Invalid commit hash format.');
        }
        cmd = `show ${commit}`;
      }
      if (file) {
        if (DANGEROUS_PATTERNS.test(file)) {
          throw new Error('Invalid file path.');
        }
        if (commit) {
          cmd = `show ${commit} -- "${file}"`;
        } else {
          cmd = `diff -- "${file}"`;
        }
      }
      diff = git(repo, cmd);
    } catch {
      // Empty diff is not an error
    }

    res.json({ diff });
  } catch (err) {
    console.error(`  ✗ diff error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  }
});

// ---- POST /checkout --------------------------------------------------------
app.post('/checkout', (req, res) => {
  try {
    const { repoPath, branchName } = req.body;
    const repo = validateRepoPath(repoPath);
    const branch = validateBranchName(branchName);

    git(repo, `checkout ${branch}`);
    console.log(`  ✓ Checked out branch: ${branch}`);
    res.json({ success: true, message: `Successfully checked out branch '${branch}'.` });
  } catch (err) {
    console.error(`  ✗ checkout error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  }
});

// ---- POST /checkout-commit --------------------------------------------------
app.post('/checkout-commit', (req, res) => {
  try {
    const { repoPath, commitHash } = req.body;
    const repo = validateRepoPath(repoPath);
    if (!commitHash || !/^[a-fA-F0-9]{7,40}$/.test(commitHash)) {
      throw new Error('Invalid commit hash format.');
    }

    git(repo, `checkout ${commitHash}`);
    console.log(`  ✓ Checked out commit: ${commitHash}`);
    res.json({ success: true, message: `Successfully checked out commit '${commitHash}'.` });
  } catch (err) {
    console.error(`  ✗ checkout-commit error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  }
});

// ---- POST /delete-branch ---------------------------------------------------
app.post('/delete-branch', (req, res) => {
  try {
    const { repoPath, branchName } = req.body;
    const repo = validateRepoPath(repoPath);
    const branch = validateBranchName(branchName);

    // Prevent deleting the current branch
    const current = git(repo, 'rev-parse --abbrev-ref HEAD');
    if (branch === current) {
      throw new Error('Cannot delete the currently checked out branch.');
    }

    git(repo, `branch -D ${branch}`);
    console.log(`  ✓ Deleted branch: ${branch}`);
    res.json({ success: true, message: `Successfully deleted branch '${branch}'.` });
  } catch (err) {
    console.error(`  ✗ delete-branch error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  }
});

// ---- POST /merge-branch ----------------------------------------------------
app.post('/merge-branch', (req, res) => {
  let stashed = false;
  let repo;
  try {
    const { repoPath, sourceBranch, targetBranch, tagName, gitUser, commitMessage } = req.body;
    repo = validateRepoPath(repoPath);
    const source = validateBranchName(sourceBranch);
    const target = validateBranchName(targetBranch);

    // Stash any uncommitted modifications
    try {
      const stashOutput = git(repo, 'stash');
      if (stashOutput && !stashOutput.includes('No local changes to save')) {
        stashed = true;
        console.log(`  -> Stashed local changes in ${repo}`);
      }
    } catch (e) {
      // Ignore
    }

    // Configure user locally for this operation
    if (gitUser && gitUser.name && gitUser.email) {
      try {
        git(repo, `config user.name "${gitUser.name}"`);
        git(repo, `config user.email "${gitUser.email}"`);
      } catch (configErr) {
        console.warn('  warning: failed to set local user config:', configErr.message);
      }
    }

    // Checkout target branch first
    git(repo, `checkout ${target}`);

    // Merge source branch into target forcing a merge commit (--no-ff) containing the task name and assignees
    const finalCommitMsg = commitMessage || `Merge task branch '${source}' by ${gitUser ? gitUser.name : 'System'}`;
    const mergeOutput = git(repo, `merge ${source} --no-ff -m "${finalCommitMsg.replace(/"/g, '\\"')}"`);

    // If tag is requested, create tag
    if (tagName) {
      const sanitizedTag = validateBranchName(tagName);
      git(repo, `tag -a ${sanitizedTag} -m "Merged branch ${source} into ${target}"`);
      console.log(`  -> Created git tag: ${sanitizedTag}`);
    }

    // Delete the source branch since it is merged
    git(repo, `branch -D ${source}`);

    console.log(`  ✓ Merged branch ${source} into ${target} and deleted ${source}`);

    res.json({
      success: true,
      message: `Branch '${source}' successfully merged into '${target}' and deleted.`,
      mergeOutput
    });
  } catch (err) {
    console.error(`  ✗ merge-branch error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  } finally {
    // Restore stash if stashed
    if (stashed && repo) {
      try {
        git(repo, 'stash pop');
        console.log(`  -> Popped stashed changes in ${repo}`);
      } catch (e) {
        console.error(`  ✗ Failed to pop stash: ${e.message}`);
      }
    }
  }
});

// ---- POST /promote-develop -------------------------------------------------
app.post('/promote-develop', (req, res) => {
  let stashed = false;
  let repo;
  try {
    const { repoPath, tagName, gitUser } = req.body;
    repo = validateRepoPath(repoPath);

    // Stash changes
    try {
      const stashOutput = git(repo, 'stash');
      if (stashOutput && !stashOutput.includes('No local changes to save')) {
        stashed = true;
        console.log(`  -> Stashed local changes in ${repo}`);
      }
    } catch (e) {}

    // Configure user locally for this operation
    if (gitUser && gitUser.name && gitUser.email) {
      try {
        git(repo, `config user.name "${gitUser.name}"`);
        git(repo, `config user.email "${gitUser.email}"`);
      } catch (configErr) {
        console.warn('  warning: failed to set local user config:', configErr.message);
      }
    }

    // Checkout main
    git(repo, 'checkout main');

    // Merge develop into main forcing non-fast-forward
    const mergeOutput = git(repo, `merge develop --no-ff -m "Promote develop to main by ${gitUser ? gitUser.name : 'System'}"`);

    // Tag if requested
    if (tagName) {
      const sanitizedTag = validateBranchName(tagName);
      git(repo, `tag -a ${sanitizedTag} -m "Release version ${sanitizedTag}"`);
      console.log(`  -> Created release tag: ${sanitizedTag}`);
    }

    // Go back to develop
    git(repo, 'checkout develop');

    console.log(`  ✓ Promoted develop to main in ${repo}`);

    res.json({
      success: true,
      message: "Successfully merged 'develop' into 'main'.",
      mergeOutput
    });
  } catch (err) {
    console.error(`  ✗ promote-develop error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  } finally {
    if (stashed && repo) {
      try {
        git(repo, 'stash pop');
        console.log(`  -> Popped stashed changes in ${repo}`);
      } catch (e) {}
    }
  }
});

// ---- POST /deploy-to-production --------------------------------------------
app.post('/deploy-to-production', (req, res) => {
  let stashed = false;
  let repo;
  try {
    const { repoPath, productionRepoPath } = req.body;
    repo = validateRepoPath(repoPath);

    if (!productionRepoPath) {
      throw new Error('productionRepoPath is required.');
    }

    const prodRepo = path.resolve(productionRepoPath.trim());
    if (DANGEROUS_PATTERNS.test(prodRepo)) {
      throw new Error('productionRepoPath contains invalid characters.');
    }

    // Ensure production directory exists
    if (!fs.existsSync(prodRepo)) {
      fs.mkdirSync(prodRepo, { recursive: true });
    }

    // Stash changes in production repo if it is a git repo
    const prodGitDir = path.join(prodRepo, '.git');
    let prodStashed = false;
    if (fs.existsSync(prodGitDir)) {
      try {
        const stashOutput = execSync('git stash', { cwd: prodRepo, encoding: 'utf-8' });
        if (stashOutput && !stashOutput.includes('No local changes to save')) {
          prodStashed = true;
          console.log(`  -> Stashed changes in production repo at ${prodRepo}`);
        }
      } catch (e) {}
    }

    let deployOutput = '';
    if (!fs.existsSync(prodGitDir)) {
      // Clone from local repo
      deployOutput = execSync(`git clone "${repo}" "${prodRepo}"`, { encoding: 'utf-8' });
      // Ensure we are tracking main branch on production
      execSync('git checkout main', { cwd: prodRepo });
    } else {
      // Pull main branch in production repo
      execSync('git checkout main', { cwd: prodRepo });
      deployOutput = execSync(`git pull "${repo}" main`, { cwd: prodRepo, encoding: 'utf-8' });
    }

    // Restore stash in production if stashed
    if (prodStashed) {
      try {
        execSync('git stash pop', { cwd: prodRepo });
        console.log(`  -> Popped stashed changes in production repo`);
      } catch (e) {}
    }

    console.log(`  ✓ Deployed changes to production repo at ${prodRepo}`);

    res.json({
      success: true,
      message: `Successfully deployed to production repository at ${prodRepo}.`,
      deployOutput
    });
  } catch (err) {
    console.error(`  ✗ deploy-to-production error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  }
});

// ---- POST /sync -------------------------------------------------------------
app.post('/sync', (req, res) => {
  let stashed = false;
  let repo;
  try {
    const { repoPath } = req.body;
    repo = validateRepoPath(repoPath);

    // Stash local changes if any
    try {
      const stashOutput = git(repo, 'stash');
      if (stashOutput && !stashOutput.includes('No local changes to save')) {
        stashed = true;
        console.log(`  -> Stashed local changes in ${repo}`);
      }
    } catch (e) {}

    // Run fetch to pull remote branches/tags updates
    let fetchOutput = '';
    try {
      fetchOutput = git(repo, 'fetch --all --tags');
      console.log(`  -> Synced remote updates in ${repo}`);
    } catch (fetchErr) {
      console.warn('  warning: git fetch --all --tags failed:', fetchErr.message);
      fetchOutput = 'No remote configured or fetch failed: ' + fetchErr.message;
    }

    res.json({
      success: true,
      message: 'Successfully synchronized repository with remote origin.',
      fetchOutput
    });
  } catch (err) {
    console.error(`  ✗ sync error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  } finally {
    if (stashed && repo) {
      try {
        git(repo, 'stash pop');
        console.log(`  -> Popped stashed changes in ${repo}`);
      } catch (e) {}
    }
  }
});
// ---- POST /workspace/init ----------------------------------------------------
app.post('/workspace/init', (req, res) => {
  try {
    const { repoPath, username } = req.body;
    const repo = validateRepoPath(repoPath);
    if (!username || typeof username !== 'string') {
      return res.status(400).json({ success: false, message: 'username is required' });
    }

    const sanitizedUser = username.replace(/[^a-zA-Z0-9_\-]/g, '').trim();
    const workspacesDir = `${repo}_workspaces`;
    if (!fs.existsSync(workspacesDir)) {
      fs.mkdirSync(workspacesDir, { recursive: true });
    }

    const userWorkspace = path.join(workspacesDir, sanitizedUser);
    if (!fs.existsSync(userWorkspace)) {
      console.log(`Cloning central repo ${repo} to developer workspace ${userWorkspace}...`);
      execSync(`git clone "${repo}" "${userWorkspace}"`, { stdio: 'ignore' });
      // Configure local username/email for the clone
      execSync(`git config user.name "${sanitizedUser}"`, { cwd: userWorkspace, stdio: 'ignore' });
      execSync(`git config user.email "${sanitizedUser}@projectflow.local"`, { cwd: userWorkspace, stdio: 'ignore' });
    }

    res.json({ success: true, workspacePath: userWorkspace });
  } catch (err) {
    console.error(`  ✗ workspace-init error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  }
});

// ---- POST /workspace/backup ----------------------------------------------------
app.post('/workspace/backup', (req, res) => {
  try {
    const { repoPath, username, branchName, taskTitle } = req.body;
    const repo = validateRepoPath(repoPath);
    if (!username || !branchName) {
      return res.status(400).json({ success: false, message: 'username and branchName are required' });
    }

    const sanitizedUser = username.replace(/[^a-zA-Z0-9_\-]/g, '').trim();
    const userWorkspace = path.join(`${repo}_workspaces`, sanitizedUser);

    if (!fs.existsSync(userWorkspace)) {
      return res.status(404).json({ success: false, message: 'Workspace clone not found.' });
    }

    // Checkout the branch
    try {
      execSync(`git checkout ${branchName}`, { cwd: userWorkspace, stdio: 'ignore' });
    } catch (e) {
      // If branch not present locally, fetch and checkout
      execSync(`git fetch origin`, { cwd: userWorkspace, stdio: 'ignore' });
      execSync(`git checkout -b ${branchName} origin/${branchName}`, { cwd: userWorkspace, stdio: 'ignore' });
    }

    // Stage changes (including simulated work if any file exists/changed)
    execSync(`git add -A`, { cwd: userWorkspace, stdio: 'ignore' });

    // Commit if there are changes
    let committed = false;
    try {
      const status = execSync(`git status --porcelain`, { cwd: userWorkspace }).toString();
      if (status.trim().length > 0) {
        execSync(`git commit -m "End-of-day automatic backup for task: ${taskTitle || 'Progress'}"`, { cwd: userWorkspace, stdio: 'ignore' });
        committed = true;
      }
    } catch (e) {
      // Ignore commit failures
    }

    // Push to origin
    let pushed = false;
    try {
      execSync(`git push origin ${branchName}`, { cwd: userWorkspace, stdio: 'ignore' });
      pushed = true;
    } catch (e) {
      console.warn(`  warning: failed to push backup: ${e.message}`);
    }

    res.json({ success: true, committed, pushed });
  } catch (err) {
    console.error(`  ✗ workspace-backup error: ${err.message}`);
    res.status(400).json({ success: false, message: err.message });
  }
});
// ---------------------------------------------------------------------------
// Global error handler
// ---------------------------------------------------------------------------
app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ success: false, message: 'Internal server error.' });
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
app.listen(PORT, () => {
  console.log(`\n🚀  Git Agent Server running on http://localhost:${PORT}`);
  console.log(`    Health check → GET http://localhost:${PORT}/health\n`);
});
