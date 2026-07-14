const express = require('express');
const http = require('http');
const https = require('https');
const router = express.Router();
const { queryAll, queryGet, runSql, createNotification, createAuditEntry } = require('../db/init');
const { sendEmail } = require('../utils/mailer');

/**
 * Helper: make an HTTP request using Node's built-in http/https module
 * @param {string} url - Full URL to request
 * @param {string} method - HTTP method (GET, POST, etc.)
 * @param {object|null} body - Request body (will be JSON-stringified)
 * @returns {Promise<object>} Parsed JSON response
 */
function httpRequest(url, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const lib = parsed.protocol === 'https:' ? https : http;
    const options = {
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      method,
      headers: { 'Content-Type': 'application/json' },
    };
    const req = lib.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve({ raw: data });
        }
      });
    });
    req.on('error', (err) => reject(err));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
});

router.get('/', async (req, res) => {
  try {
    const isAdmin = req.user.role === 'admin';
    let query = `SELECT b.*, u.display_name as created_by_name, u2.display_name as secondary_owner_name, ua.display_name as approved_by_name,
      (SELECT COUNT(*) FROM tasks t WHERE t.board_id = b.id) as task_count
      FROM boards b 
      LEFT JOIN users u ON b.created_by = u.id 
      LEFT JOIN users u2 ON b.secondary_owner_id = u2.id
      LEFT JOIN users ua ON b.approved_by = ua.id`;
    const params = [];
    if (isAdmin) {
      query += " WHERE b.status IN ('active', 'pending_approval')";
    } else {
      query += ` WHERE ((b.status = 'active' AND b.id IN (SELECT board_id FROM board_members WHERE user_id = ?)) OR (b.status = 'pending_approval' AND b.created_by = ?))`;
      params.push(req.user.id, req.user.id);
    }
    query += ' ORDER BY b.created_at ASC';
    res.json(await queryAll(query, params));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/pending', async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
    res.json(await queryAll(`SELECT b.*, u.display_name as created_by_name FROM boards b LEFT JOIN users u ON b.created_by = u.id WHERE b.status = 'pending_approval' ORDER BY b.created_at ASC`));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/:id', async (req, res) => {
  try {
    if (req.params.id === 'pending') return;
    const isAdmin = req.user.role === 'admin';
    let query = `SELECT b.*, u.display_name as created_by_name, u2.display_name as secondary_owner_name, ua.display_name as approved_by_name FROM boards b LEFT JOIN users u ON b.created_by = u.id LEFT JOIN users u2 ON b.secondary_owner_id = u2.id LEFT JOIN users ua ON b.approved_by = ua.id WHERE b.id = ?`;
    const params = [req.params.id];
    if (!isAdmin) {
      query += ` AND ((b.status = 'active' AND b.id IN (SELECT board_id FROM board_members WHERE user_id = ?)) OR (b.status = 'pending_approval' AND b.created_by = ?))`;
      params.push(req.user.id, req.user.id);
    }
    const board = await queryGet(query, params);
    if (!board) return res.status(404).json({ error: 'Board not found' });
    res.json(board);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/:id/members', async (req, res) => {
  try {
    res.json(await queryAll(`SELECT bm.*, u.display_name, u.username, u.id as user_id, u.role as global_role FROM board_members bm JOIN users u ON bm.user_id = u.id WHERE bm.board_id = ? ORDER BY bm.role DESC, u.display_name ASC`, [req.params.id]));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/:id/role', async (req, res) => {
  try {
    const membership = await queryGet('SELECT role FROM board_members WHERE board_id = ? AND user_id = ?', [req.params.id, req.user.id]);
    const isAdmin = req.user.role === 'admin';
    res.json({ role: membership ? membership.role : null, isAdmin, globalRole: req.user.role, canAssign: isAdmin || (membership && membership.role === 'leader') });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  try {
    const { name, description, report_time, ai_reports_enabled, members, planned_start_date, planned_end_date, git_server_url, repo_path, type, production_server_url, production_repo_path, division, extended_end_date, delay_reason, secondary_owner_id } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Board name is required' });
    const isAdmin = req.user.role === 'admin';
    const boardType = type === 'personal' ? 'personal' : 'official';
    
    // Personal boards don't require approvals and don't get Git access.
    // Official boards require admin approval (if created by non-admin) and get Git.
    const boardStatus = (boardType === 'personal' || isAdmin) ? 'active' : 'pending_approval';
    const finalGitUrl = (boardType === 'official') ? (git_server_url || null) : null;
    const finalRepoPath = (boardType === 'official') ? (repo_path || null) : null;
    
    const aiEnabled = ai_reports_enabled !== undefined ? (ai_reports_enabled ? 1 : 0) : 1;
    const result = await runSql(
      `INSERT INTO boards (name, description, report_time, ai_reports_enabled, created_by, status, planned_start_date, planned_end_date, approved_by, approved_at, git_server_url, repo_path, type, production_server_url, production_repo_path, division, extended_end_date, delay_reason, secondary_owner_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [name.trim(), description || '', report_time || '23:30', aiEnabled, req.user.id, boardStatus, planned_start_date || null, planned_end_date || null, (boardStatus === 'active') ? req.user.id : null, (boardStatus === 'active') ? new Date().toISOString() : null, finalGitUrl, finalRepoPath, boardType, production_server_url || null, production_repo_path || null, division || null, extended_end_date || null, delay_reason || null, secondary_owner_id ? parseInt(secondary_owner_id) : null]
    );
    const board = await queryGet('SELECT * FROM boards WHERE id = ?', [result.lastInsertRowid]);
    await runSql('INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [board.id, req.user.id, 'leader']);
    if (secondary_owner_id) {
      await runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [board.id, parseInt(secondary_owner_id), 'leader']);
    }
    if (req.user.role !== 'admin') {
      const adminUser = await queryGet("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
      if (adminUser) {
        await runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [board.id, adminUser.id, 'leader']);
        await createNotification(adminUser.id, 'board_created', 'New Board Created', `${req.user.display_name} created: "${name.trim()}"`, { boardId: board.id });
      }
    }
    if (members && Array.isArray(members)) {
      for (const userId of members) {
        if (userId !== req.user.id && userId !== parseInt(secondary_owner_id)) {
          await runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [board.id, userId, 'member']);
        }
      }
    }
    await runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, NULL, ?, ?, ?)`, [board.id, req.user.id, 'board_created', `Board "${name.trim()}" created`]);
    await createAuditEntry('board_created', req.user.id, 'board', board.id, `Board "${name.trim()}" created by ${req.user.display_name}`);
    
    // Proactively trigger Git repo initialization check if configured
    if (board.git_server_url && board.repo_path) {
      const baseUrl = board.git_server_url.replace(/\/+$/, '');
      const repoParam = encodeURIComponent(board.repo_path);
      httpRequest(`${baseUrl}/repo-info?repoPath=${repoParam}`).catch(e => console.warn('Auto-init check warning:', e.message));
    }

    res.status(201).json(board);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/:id/approve', async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
    const { id } = req.params;
    const { name, description, new_owner } = req.body;
    const board = await queryGet('SELECT * FROM boards WHERE id = ? AND status = ?', [id, 'pending_approval']);
    if (!board) return res.status(404).json({ error: 'Pending board not found' });
    const finalName = (name && name.trim()) ? name.trim() : board.name;
    const finalDesc = description !== undefined ? description : board.description;
    await runSql(`UPDATE boards SET status = 'active', approved_by = ?, approved_at = datetime('now', 'localtime'), name = ?, description = ? WHERE id = ?`, [req.user.id, finalName, finalDesc, id]);
    if (new_owner && new_owner !== board.created_by) {
      await runSql('UPDATE board_members SET role = ? WHERE board_id = ? AND user_id = ?', ['member', id, board.created_by]);
      await runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [id, new_owner, 'leader']);
      await runSql('UPDATE board_members SET role = ? WHERE board_id = ? AND user_id = ?', ['leader', id, new_owner]);
    }
    await createNotification(board.created_by, 'board_approved', 'Board Approved!', `Your board "${finalName}" has been approved.`, { boardId: board.id });
    await createAuditEntry('board_approved', req.user.id, 'board', board.id, `Board "${finalName}" approved`);
    
    // Send email to the creator
    const creator = await queryGet('SELECT username FROM users WHERE id = ?', [board.created_by]);
    if (creator) {
      const emailTo = creator.username.includes('@') ? creator.username : `${creator.username}@example.com`;
      sendEmail(
        emailTo,
        '✅ Project Approved',
        `Good news! Your project board "${finalName}" has been approved by ${req.user.display_name}.`,
        `<p>Good news! Your project board <strong>"${finalName}"</strong> has been approved by ${req.user.display_name}.</p>`
      );
    }

    res.json(await queryGet('SELECT b.*, u.display_name as created_by_name FROM boards b LEFT JOIN users u ON b.created_by = u.id WHERE b.id = ?', [id]));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/:id/reject', async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
    const { id } = req.params;
    const { reason } = req.body;
    const board = await queryGet('SELECT * FROM boards WHERE id = ? AND status = ?', [id, 'pending_approval']);
    if (!board) return res.status(404).json({ error: 'Pending board not found' });
    await runSql(`UPDATE boards SET status = 'rejected', rejection_reason = ?, approved_by = ?, approved_at = datetime('now', 'localtime') WHERE id = ?`, [reason || 'No reason provided', req.user.id, id]);
    await createNotification(board.created_by, 'board_rejected', 'Board Request Rejected', `Your board "${board.name}" was rejected. Reason: ${reason || 'No reason provided'}`, { boardId: board.id, reason });
    await createAuditEntry('board_rejected', req.user.id, 'board', board.id, `Board "${board.name}" rejected`, { reason });
    
    // Send email to the creator
    const creator = await queryGet('SELECT username FROM users WHERE id = ?', [board.created_by]);
    if (creator) {
      const emailTo = creator.username.includes('@') ? creator.username : `${creator.username}@example.com`;
      sendEmail(
        emailTo,
        '❌ Project Request Rejected',
        `Your project board "${board.name}" request was rejected. Reason: ${reason || 'No reason provided'}`,
        `<p>Your project board <strong>"${board.name}"</strong> request was rejected.</p><p>Reason: ${reason || 'No reason provided'}</p>`
      );
    }

    res.json({ message: 'Board rejected', reason: reason || 'No reason provided' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, report_time, ai_reports_enabled, members, planned_start_date, planned_end_date, git_server_url, repo_path, type, production_server_url, production_repo_path, division, extended_end_date, delay_reason, secondary_owner_id } = req.body;
    const existing = await queryGet('SELECT * FROM boards WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Board not found' });
    const isAdmin = req.user.role === 'admin';
    const boardType = type !== undefined ? (type === 'personal' ? 'personal' : 'official') : (existing.type || 'official');
    const aiEnabled = ai_reports_enabled !== undefined ? (ai_reports_enabled ? 1 : 0) : (existing.ai_reports_enabled !== undefined ? existing.ai_reports_enabled : 1);
    
    // If it's a personal board, clear Git url and repo path
    const finalGitUrl = (boardType === 'official') ? (isAdmin ? (git_server_url !== undefined ? (git_server_url || null) : existing.git_server_url) : existing.git_server_url) : null;
    const finalRepoPath = (boardType === 'official') ? (isAdmin ? (repo_path !== undefined ? (repo_path || null) : existing.repo_path) : existing.repo_path) : null;
    
    await runSql(`UPDATE boards SET name = ?, description = ?, report_time = ?, ai_reports_enabled = ?, planned_start_date = ?, planned_end_date = ?, git_server_url = ?, repo_path = ?, type = ?, production_server_url = ?, production_repo_path = ?, division = ?, extended_end_date = ?, delay_reason = ?, secondary_owner_id = ? WHERE id = ?`,
      [name || existing.name, description !== undefined ? description : existing.description, report_time || existing.report_time, aiEnabled, planned_start_date !== undefined ? planned_start_date : existing.planned_start_date, planned_end_date !== undefined ? planned_end_date : existing.planned_end_date, finalGitUrl, finalRepoPath, boardType, production_server_url !== undefined ? production_server_url : existing.production_server_url, production_repo_path !== undefined ? production_repo_path : existing.production_repo_path, division !== undefined ? division : existing.division, extended_end_date !== undefined ? extended_end_date : existing.extended_end_date, delay_reason !== undefined ? delay_reason : existing.delay_reason, secondary_owner_id !== undefined ? (secondary_owner_id ? parseInt(secondary_owner_id) : null) : existing.secondary_owner_id, id]);
    
    if (secondary_owner_id !== undefined) {
      if (secondary_owner_id) {
        await runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [id, parseInt(secondary_owner_id), 'leader']);
      }
    }

    if (members && Array.isArray(members)) {
      const currentLeaders = await queryAll("SELECT user_id FROM board_members WHERE board_id = ? AND role = 'leader'", [id]);
      const leaderIds = currentLeaders.map(l => l.user_id);
      await runSql('DELETE FROM board_members WHERE board_id = ?', [id]);
      for (const userId of leaderIds) {
        await runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [id, userId, 'leader']);
      }
      for (const userId of members) {
        if (!leaderIds.includes(userId) && userId !== parseInt(secondary_owner_id)) {
          await runSql('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)', [id, userId, 'member']);
        }
      }
    }
    
    const board = await queryGet('SELECT * FROM boards WHERE id = ?', [id]);
    // Proactively trigger Git repo initialization check if configured
    if (board.git_server_url && board.repo_path) {
      const baseUrl = board.git_server_url.replace(/\/+$/, '');
      const repoParam = encodeURIComponent(board.repo_path);
      httpRequest(`${baseUrl}/repo-info?repoPath=${repoParam}`).catch(e => console.warn('Auto-init check warning:', e.message));
    }

    res.json(board);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/boards/:id/git-info — Aggregate git data from Git Agent server
router.get('/:id/git-info', async (req, res) => {
  try {
    const board = await queryGet('SELECT git_server_url, repo_path FROM boards WHERE id = ?', [req.params.id]);
    if (!board) return res.status(404).json({ error: 'Board not found' });
    if (!board.git_server_url || !board.repo_path) {
      return res.json({ configured: false });
    }
    const baseUrl = board.git_server_url.replace(/\/+$/, '');
    const repoParam = encodeURIComponent(board.repo_path);
    const [repoInfo, commits, branches] = await Promise.all([
      httpRequest(`${baseUrl}/repo-info?repoPath=${repoParam}`),
      httpRequest(`${baseUrl}/commits?repoPath=${repoParam}&limit=50`),
      httpRequest(`${baseUrl}/branches?repoPath=${repoParam}`),
    ]);
    res.json({ configured: true, repoInfo, commits, branches });
  } catch (err) {
    res.status(502).json({ error: 'Failed to reach Git Agent server', details: err.message });
  }
});

// POST /api/boards/:id/git-checkout — Switch to a branch on the server
router.post('/:id/git-checkout', async (req, res) => {
  try {
    const { branchName } = req.body;
    if (!branchName) return res.status(400).json({ error: 'branchName is required' });
    const board = await queryGet('SELECT git_server_url, repo_path FROM boards WHERE id = ?', [req.params.id]);
    if (!board || !board.git_server_url || !board.repo_path) {
      return res.status(400).json({ error: 'Git is not configured for this board' });
    }
    const baseUrl = board.git_server_url.replace(/\/+$/, '');
    const response = await httpRequest(`${baseUrl}/checkout`, 'POST', { repoPath: board.repo_path, branchName });
    res.json(response);
  } catch (err) {
    res.status(502).json({ error: 'Checkout failed', details: err.message });
  }
});

// POST /api/boards/:id/git-delete-branch — Delete a branch on the server
router.post('/:id/git-delete-branch', async (req, res) => {
  try {
    const { branchName } = req.body;
    if (!branchName) return res.status(400).json({ error: 'branchName is required' });
    const board = await queryGet('SELECT git_server_url, repo_path FROM boards WHERE id = ?', [req.params.id]);
    if (!board || !board.git_server_url || !board.repo_path) {
      return res.status(400).json({ error: 'Git is not configured for this board' });
    }
    const baseUrl = board.git_server_url.replace(/\/+$/, '');
    const response = await httpRequest(`${baseUrl}/delete-branch`, 'POST', { repoPath: board.repo_path, branchName });
    res.json(response);
  } catch (err) {
    res.status(502).json({ error: 'Delete branch failed', details: err.message });
  }
});

// POST /api/boards/:id/git-create-branch — Create a branch on the server
router.post('/:id/git-create-branch', async (req, res) => {
  try {
    const { branchName } = req.body;
    if (!branchName) return res.status(400).json({ error: 'branchName is required' });
    const board = await queryGet('SELECT git_server_url, repo_path FROM boards WHERE id = ?', [req.params.id]);
    if (!board || !board.git_server_url || !board.repo_path) {
      return res.status(400).json({ error: 'Git is not configured for this board' });
    }
    const baseUrl = board.git_server_url.replace(/\/+$/, '');
    const response = await httpRequest(`${baseUrl}/create-branch`, 'POST', { repoPath: board.repo_path, branchName });
    res.json(response);
  } catch (err) {
    res.status(502).json({ error: 'Create branch failed', details: err.message });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (Number(id) === 1) return res.status(400).json({ error: 'Cannot delete the default board' });
    const existing = await queryGet('SELECT * FROM boards WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Board not found' });
    await runSql('UPDATE tasks SET board_id = 1 WHERE board_id = ?', [id]);
    await runSql('UPDATE activity_logs SET board_id = 1 WHERE board_id = ?', [id]);
    await runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (1, NULL, ?, ?, ?)`, [req.user.id, 'board_deleted', `Board "${existing.name}" deleted, tasks moved to General`]);
    await createAuditEntry('board_deleted', req.user.id, 'board', parseInt(id), `Board "${existing.name}" deleted`);
    await runSql('DELETE FROM board_members WHERE board_id = ?', [id]);
    await runSql('DELETE FROM boards WHERE id = ?', [id]);
    res.json({ message: 'Board deleted, tasks moved to General' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/boards/:id/git-promote-develop — Promote develop branch to main
router.post('/:id/git-promote-develop', async (req, res) => {
  try {
    const { tagName } = req.body;
    const board = await queryGet('SELECT git_server_url, repo_path FROM boards WHERE id = ?', [req.params.id]);
    if (!board || !board.git_server_url || !board.repo_path) {
      return res.status(400).json({ error: 'Git is not configured for this board' });
    }

    // Resolve author email for local config
    const user = await queryGet('SELECT username FROM users WHERE id = ?', [req.user.id]);
    const userEmail = user && user.username.includes('@') ? user.username : `${user ? user.username : 'user'}@projectflow.local`;

    const baseUrl = board.git_server_url.replace(/\/+$/, '');
    const response = await httpRequest(`${baseUrl}/promote-develop`, 'POST', {
      repoPath: board.repo_path,
      tagName,
      gitUser: {
        name: req.user.display_name,
        email: userEmail
      }
    });
    
    // Log in activity logs & audits
    const detail = `Promoted develop branch to main for project: "${req.params.id}"${tagName ? ` with version tag "${tagName}"` : ''}`;
    await runSql(`INSERT INTO activity_logs (board_id, user_id, action, details) VALUES (?, ?, ?, ?)`, [req.params.id, req.user.id, 'git_promote', detail]);
    await createAuditEntry('git_promote', req.user.id, 'board', req.params.id, detail);

    res.json(response);
  } catch (err) {
    res.status(502).json({ error: 'Promotion failed', details: err.message });
  }
});

// POST /api/boards/:id/git-sync — Synchronize repository branches with remote
router.post('/:id/git-sync', async (req, res) => {
  try {
    const board = await queryGet('SELECT git_server_url, repo_path FROM boards WHERE id = ?', [req.params.id]);
    if (!board || !board.git_server_url || !board.repo_path) {
      return res.status(400).json({ error: 'Git is not configured for this board' });
    }
    const baseUrl = board.git_server_url.replace(/\/+$/, '');
    const response = await httpRequest(`${baseUrl}/sync`, 'POST', { repoPath: board.repo_path });

    // Log in activity logs & audits
    const detail = `Synchronized repository remote origin branches for project path: "${board.repo_path}"`;
    await runSql(`INSERT INTO activity_logs (board_id, user_id, action, details) VALUES (?, ?, ?, ?)`, [req.params.id, req.user.id, 'git_sync', detail]);
    await createAuditEntry('git_sync', req.user.id, 'board', req.params.id, detail);

    res.json(response);
  } catch (err) {
    res.status(502).json({ error: 'Sync failed', details: err.message });
  }
});

// GET /api/boards/:id/git-tags — Fetch tags for a board
router.get('/:id/git-tags', async (req, res) => {
  try {
    const board = await queryGet('SELECT git_server_url, repo_path FROM boards WHERE id = ?', [req.params.id]);
    if (!board || !board.git_server_url || !board.repo_path) {
      return res.json([]);
    }
    const baseUrl = board.git_server_url.replace(/\/+$/, '');
    const repoParam = encodeURIComponent(board.repo_path);
    const response = await httpRequest(`${baseUrl}/repo-info?repoPath=${repoParam}`);
    res.json(response.tags || []);
  } catch (err) {
    res.json([]);
  }
});

// GET /api/boards/:id/git-diff — Retrieve file or repository differences
router.get('/:id/git-diff', async (req, res) => {
  try {
    const { commit, file } = req.query;
    const board = await queryGet('SELECT git_server_url, repo_path FROM boards WHERE id = ?', [req.params.id]);
    if (!board || !board.git_server_url || !board.repo_path) {
      return res.status(400).json({ error: 'Git is not configured for this board' });
    }
    const baseUrl = board.git_server_url.replace(/\/+$/, '');
    let url = `${baseUrl}/diff?repoPath=${encodeURIComponent(board.repo_path)}`;
    if (commit) url += `&commit=${encodeURIComponent(commit)}`;
    if (file) url += `&file=${encodeURIComponent(file)}`;

    const response = await httpRequest(url);
    res.json(response);
  } catch (err) {
    res.status(502).json({ error: 'Failed to retrieve diff', details: err.message });
  }
});

// POST /api/boards/:id/git-deploy-production — Deploy main branch to production repository
router.post('/:id/git-deploy-production', async (req, res) => {
  try {
    const board = await queryGet('SELECT git_server_url, repo_path, production_server_url, production_repo_path FROM boards WHERE id = ?', [req.params.id]);
    if (!board || !board.git_server_url || !board.repo_path) {
      return res.status(400).json({ error: 'Git is not configured for this board' });
    }
    if (!board.production_repo_path) {
      return res.status(400).json({ error: 'Production repository path is not configured' });
    }
    const baseUrl = board.git_server_url.replace(/\/+$/, '');
    const response = await httpRequest(`${baseUrl}/deploy-to-production`, 'POST', { 
      repoPath: board.repo_path,
      productionRepoPath: board.production_repo_path
    });

    // Log in activity logs & audits
    const detail = `Deployed main branch to production repository at "${board.production_repo_path}"`;
    await runSql(`INSERT INTO activity_logs (board_id, user_id, action, details) VALUES (?, ?, ?, ?)`, [req.params.id, req.user.id, 'git_deploy', detail]);
    await createAuditEntry('git_deploy', req.user.id, 'board', req.params.id, detail);

    // If production_server_url is configured, notify it
    if (board.production_server_url) {
      try {
        console.log(`Notifying production server at ${board.production_server_url}...`);
        await httpRequest(`${board.production_server_url}/health`);
      } catch (notifyErr) {
        console.warn(`Could not reach production server health URL: ${notifyErr.message}`);
      }
    }

    res.json(response);
  } catch (err) {
    res.status(502).json({ error: 'Deployment failed', details: err.message });
  }
});

// POST /api/boards/:id/git-checkout-commit — Checkout a specific version/commit in the workspace
router.post('/:id/git-checkout-commit', async (req, res) => {
  try {
    const { commitHash } = req.body;
    if (!commitHash || !/^[a-fA-F0-9]{7,40}$/.test(commitHash)) {
      return res.status(400).json({ error: 'Invalid commit hash format' });
    }
    const board = await queryGet('SELECT git_server_url, repo_path FROM boards WHERE id = ?', [req.params.id]);
    if (!board || !board.git_server_url || !board.repo_path) {
      return res.status(400).json({ error: 'Git is not configured for this board' });
    }
    const baseUrl = board.git_server_url.replace(/\/+$/, '');
    const response = await httpRequest(`${baseUrl}/checkout-commit`, 'POST', {
      repoPath: board.repo_path,
      commitHash
    });

    if (response && response.success) {
      // Log checkout event
      const detail = `Workspace checked out to commit version "${commitHash}"`;
      await runSql(`INSERT INTO activity_logs (board_id, user_id, action, details) VALUES (?, ?, ?, ?)`, [req.params.id, req.user.id, 'git_checkout_commit', detail]);
      await createAuditEntry('git_checkout_commit', req.user.id, 'board', req.params.id, detail);
    }

    res.json(response);
  } catch (err) {
    res.status(502).json({ error: 'Checkout failed', details: err.message });
  }
});

// GET /api/boards/divisions/reviewers — List division reviewers
router.get('/divisions/reviewers', async (req, res) => {
  try {
    const list = await queryAll(`
      SELECT dr.*, u.display_name, u.username
      FROM division_reviewers dr
      JOIN users u ON dr.user_id = u.id
      ORDER BY dr.division ASC, u.display_name ASC
    `);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/boards/divisions/reviewers — Assign reviewer to a division
router.post('/divisions/reviewers', async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
    const { division, user_id } = req.body;
    if (!division || !user_id) return res.status(400).json({ error: 'division and user_id are required' });
    await runSql('INSERT OR IGNORE INTO division_reviewers (division, user_id) VALUES (?, ?)', [division, parseInt(user_id)]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/boards/divisions/reviewers — Remove reviewer from a division
router.delete('/divisions/reviewers', async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
    const { division, user_id } = req.query;
    if (!division || !user_id) return res.status(400).json({ error: 'division and user_id are required' });
    await runSql('DELETE FROM division_reviewers WHERE division = ? AND user_id = ?', [division, parseInt(user_id)]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
