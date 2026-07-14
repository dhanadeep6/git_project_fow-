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

/**
 * Slugify a title for use in git branch names
 */
function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .substring(0, 40)
    .replace(/-$/, '');
}

/**
 * Create a git branch for a task via the Git Agent server
 */
async function createGitBranchForTask(taskId, taskTitle, boardId) {
  const board = await queryGet('SELECT git_server_url, repo_path FROM boards WHERE id = ?', [boardId]);
  if (!board || !board.git_server_url || !board.repo_path) {
    const manualNote = `🤖 **System Instruction: Task Development Guide**\n\nThis task is now **In Progress**.\n\n*Note: Git repository configuration is not active for this board.* Please develop your changes manually. When completed, submit your work and move this task to **Done/Pending Verification**!`;
    await runSql(`INSERT INTO task_notes (task_id, user_id, content) VALUES (?, ?, ?)`, [taskId, 1, manualNote]);
    return { created: false, reason: 'git_not_configured' };
  }
  const branchName = `dev/task-${taskId}-${slugify(taskTitle)}`;
  const baseUrl = board.git_server_url.replace(/\/+$/, '');
  try {
    const result = await httpRequest(`${baseUrl}/create-branch`, 'POST', {
      repoPath: board.repo_path,
      branchName,
    });
    await runSql('UPDATE tasks SET git_branch = ?, git_branch_status = ?, git_branch_error = NULL WHERE id = ?', [branchName, 'created', taskId]);
    
    // Log branch creation
    const detail = `Git branch "${branchName}" created for task "${taskTitle}"`;
    await runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, 
      [boardId, taskId, 1, 'git_branch_created', detail]);
    await createAuditEntry('git_branch_created', 1, 'task', taskId, detail);

    // Add developer instructions system note (Requirement)
    const systemNoteContent = `🤖 **System Instruction: Task Development Guide**\n\nThis task is now **In Progress**. A new Git branch \`${branchName}\` has been created for you.\n\nTo start working on this task, run these commands in your local repository:\n1. **Fetch the new branch from remote:**\n   \`\`\`bash\n   git fetch origin\n   \`\`\`\n2. **Checkout and track the new branch:**\n   \`\`\`bash\n   git checkout ${branchName}\n   \`\`\`\n3. **Develop your changes, commit them regularly, and push your branch:**\n   \`\`\`bash\n   git push origin ${branchName}\n   \`\`\`\n\nWhen done, move the task to **Done/Pending Verification** on ProjectFlow!`;
    await runSql(`INSERT INTO task_notes (task_id, user_id, content) VALUES (?, ?, ?)`, [taskId, 1, systemNoteContent]);

    // Query and initialize developer workspace directory clones for concurrent work
    try {
      const task = await queryGet('SELECT assigned_to, secondary_assignee FROM tasks WHERE id = ?', [taskId]);
      if (task) {
        if (task.assigned_to) {
          const user = await queryGet('SELECT username FROM users WHERE id = ?', [task.assigned_to]);
          if (user) {
            await httpRequest(`${baseUrl}/workspace/init`, 'POST', { repoPath: board.repo_path, username: user.username }).catch(() => {});
          }
        }
        if (task.secondary_assignee) {
          const user = await queryGet('SELECT username FROM users WHERE id = ?', [task.secondary_assignee]);
          if (user) {
            await httpRequest(`${baseUrl}/workspace/init`, 'POST', { repoPath: board.repo_path, username: user.username }).catch(() => {});
          }
        }
      }
    } catch (wsErr) {
      console.warn('  warning: failed to pre-initialize workspace directory:', wsErr.message);
    }

    return { created: true, branchName, result };
  } catch (err) {
    await runSql('UPDATE tasks SET git_branch = ?, git_branch_status = ?, git_branch_error = ? WHERE id = ?', [branchName, 'failed', err.message, taskId]);
    return { created: false, branchName, error: err.message };
  }
}

/**
 * Merge a task's git branch into develop and delete it upon approval
 */
async function mergeTaskGitBranch(taskId, boardId, userId, userName) {
  try {
    const taskDetails = await queryGet(`
      SELECT t.*, u1.display_name as primary_name, u2.display_name as secondary_name
      FROM tasks t
      LEFT JOIN users u1 ON t.assigned_to = u1.id
      LEFT JOIN users u2 ON t.secondary_assignee = u2.id
      WHERE t.id = ?
    `, [taskId]);
    if (!taskDetails || !taskDetails.git_branch || taskDetails.git_branch_status !== 'created') return;

    const board = await queryGet('SELECT git_server_url, repo_path FROM boards WHERE id = ?', [boardId]);
    if (!board || !board.git_server_url || !board.repo_path) return;

    const baseUrl = board.git_server_url.replace(/\/+$/, '');
    const repoPath = board.repo_path;
    const branchName = taskDetails.git_branch;

    // Get author email for git config
    let userEmail = 'bot@projectflow.local';
    if (userId) {
      const user = await queryGet('SELECT username FROM users WHERE id = ?', [userId]);
      if (user && user.username) {
        userEmail = user.username.includes('@') ? user.username : `${user.username}@projectflow.local`;
      }
    }

    // Build assignee description text for the merge commit message
    let assigneesText = '';
    if (taskDetails.primary_name) {
      assigneesText += ` (Assigned to: ${taskDetails.primary_name}`;
      if (taskDetails.secondary_name) {
        assigneesText += `, Secondary: ${taskDetails.secondary_name}`;
      }
      assigneesText += ')';
    } else {
      assigneesText += ' (Unassigned)';
    }
    const commitMessage = `Merge task branch '${branchName}'${assigneesText} by ${userName || 'Reviewer'}`;

    console.log(`🤖 Attempting to merge Git branch ${branchName} into develop for task ${taskId}...`);
    const result = await httpRequest(`${baseUrl}/merge-branch`, 'POST', {
      repoPath,
      sourceBranch: branchName,
      targetBranch: 'develop',
      tagName: `task-v${taskId}`,
      commitMessage,
      gitUser: {
        name: userName || 'ProjectFlow Bot',
        email: userEmail
      }
    });

    if (result && result.success) {
      await runSql('UPDATE tasks SET git_branch_status = ? WHERE id = ?', ['merged', taskId]);
      const detail = `Git branch "${branchName}" merged into "develop" and deleted for task "${taskDetails.title}"`;
      await runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, 
        [boardId, taskId, userId || 1, 'git_branch_deleted', detail]);
      await createAuditEntry('git_branch_deleted', userId || 1, 'task', taskId, detail);
      console.log(`✅ Git branch merged successfully: ${branchName}`);
    } else {
      console.error(`❌ Failed to merge Git branch ${branchName}:`, result ? result.message : 'Unknown error');
    }
  } catch (err) {
    console.error('Error merging task branch:', err.stack);
  }
}

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
});

async function canAssignTasks(user, boardId) {
  if (user.role === 'admin') return true;
  const membership = await queryGet('SELECT role FROM board_members WHERE board_id = ? AND user_id = ?', [boardId, user.id]);
  return membership && membership.role === 'leader';
}

// GET /api/tasks
router.get('/', async (req, res) => {
  try {
    const { status, board_id, search, priority, assignee } = req.query;
    const isAdmin = req.user.role === 'admin';
    let query = `SELECT t.*, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name, u2.display_name as created_by_name, u3.display_name as verified_by_name,
      (SELECT COUNT(*) FROM subtasks st WHERE st.task_id = t.id) as subtask_count,
      (SELECT COUNT(*) FROM subtasks st WHERE st.task_id = t.id AND st.completed = 1) as subtask_done,
      b.name as board_name
      FROM tasks t 
      LEFT JOIN users u1 ON t.assigned_to = u1.id 
      LEFT JOIN users u4 ON t.secondary_assignee = u4.id
      LEFT JOIN users u2 ON t.created_by = u2.id 
      LEFT JOIN users u3 ON t.verified_by = u3.id 
      LEFT JOIN boards b ON t.board_id = b.id WHERE 1=1`;
    const params = [];
    if (!isAdmin) { query += ' AND t.board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)'; params.push(req.user.id); }
    if (board_id) { query += ' AND t.board_id = ?'; params.push(board_id); }
    if (status) { query += ' AND t.status = ?'; params.push(status); }
    if (priority) { query += ' AND t.priority = ?'; params.push(priority); }
    if (assignee) { query += ' AND (t.assigned_to = ? OR t.secondary_assignee = ?)'; params.push(assignee, assignee); }
    if (search) { query += ' AND (t.title LIKE ? OR t.description LIKE ?)'; const term = `%${search}%`; params.push(term, term); }
    query += ' ORDER BY t.updated_at DESC';
    res.json(await queryAll(query, params));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tasks/stats
router.get('/stats', async (req, res) => {
  try {
    const { board_id } = req.query;
    const isAdmin = req.user.role === 'admin';
    let baseFilter = '';
    const params = [];
    if (board_id) {
      baseFilter = 'board_id = ?'; params.push(board_id);
      if (!isAdmin) { baseFilter += ' AND board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)'; params.push(req.user.id); }
    } else if (!isAdmin) { baseFilter = 'board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)'; params.push(req.user.id); }
    const whereClause = baseFilter ? `WHERE ${baseFilter}` : '';
    const andClause = baseFilter ? `WHERE ${baseFilter} AND` : 'WHERE';
    const total = await queryGet(`SELECT COUNT(*) as count FROM tasks ${whereClause}`, params);
    const todo = await queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} status = 'todo'`, params);
    const inProgress = await queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} status = 'in_progress'`, params);
    const done = await queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} status = 'done'`, params);
    const overdue = await queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} due_date < date('now', 'localtime') AND status != 'done'`, params);
    const highPriority = await queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} priority IN ('high','critical') AND status != 'done'`, params);
    const pendingVerification = await queryGet(`SELECT COUNT(*) as count FROM tasks ${andClause} verification_status = 'pending_evaluation'`, params);
    res.json({ total: total?.count || 0, todo: todo?.count || 0, in_progress: inProgress?.count || 0, done: done?.count || 0, overdue: overdue?.count || 0, high_priority: highPriority?.count || 0, pending_verification: pendingVerification?.count || 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tasks/pending-verification
router.get('/pending-verification', async (req, res) => {
  try {
    if (req.user.role !== 'admin' && req.user.role !== 'verifier') return res.status(403).json({ error: 'Access denied' });
    let query = `SELECT t.*, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name, u2.display_name as created_by_name, b.name as board_name
      FROM tasks t 
      LEFT JOIN users u1 ON t.assigned_to = u1.id 
      LEFT JOIN users u4 ON t.secondary_assignee = u4.id
      LEFT JOIN users u2 ON t.created_by = u2.id 
      LEFT JOIN boards b ON t.board_id = b.id
      WHERE t.verification_status = 'pending_evaluation'`;
    const params = [];
    if (req.user.role === 'verifier') {
      query += ' AND t.id IN (SELECT task_id FROM task_verifications WHERE assigned_to = ? AND status = ?)';
      params.push(req.user.id, 'pending');
    }
    query += ' ORDER BY CASE t.priority WHEN \'critical\' THEN 0 WHEN \'high\' THEN 1 WHEN \'medium\' THEN 2 ELSE 3 END, t.completed_at DESC';
    res.json(await queryAll(query, params));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tasks/overdue
router.get('/overdue', async (req, res) => {
  try {
    const isAdmin = req.user.role === 'admin';
    let query = `SELECT t.*, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name, b.name as board_name 
      FROM tasks t 
      LEFT JOIN users u1 ON t.assigned_to = u1.id 
      LEFT JOIN users u4 ON t.secondary_assignee = u4.id
      LEFT JOIN boards b ON t.board_id = b.id 
      WHERE t.due_date < date('now', 'localtime') AND t.status != 'done'`;
    const params = [];
    if (!isAdmin) { query += ' AND t.board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)'; params.push(req.user.id); }
    query += " ORDER BY t.due_date ASC";
    res.json(await queryAll(query, params));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks
router.post('/', async (req, res) => {
  try {
    const { title, description, status, priority, due_date, assigned_to, secondary_assignee, board_id, business_value } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: 'Title is required' });
    const boardId = board_id || 1;
    if (assigned_to && !await canAssignTasks(req.user, boardId)) return res.status(403).json({ error: 'Only the admin or board leader can assign tasks' });
    const result = await runSql(
      `INSERT INTO tasks (board_id, title, description, status, priority, due_date, assigned_to, secondary_assignee, created_by, business_value) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [boardId, title.trim(), description || '', status || 'todo', priority || 'medium', due_date || null, assigned_to || null, secondary_assignee || null, req.user.id, business_value || 0]
    );
    const task = await queryGet(`SELECT t.*, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name, u2.display_name as created_by_name FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id LEFT JOIN users u4 ON t.secondary_assignee = u4.id LEFT JOIN users u2 ON t.created_by = u2.id WHERE t.id = ?`, [result.lastInsertRowid]);
    await runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, [boardId, task.id, req.user.id, 'task_created', `Task "${title.trim()}" created${priority === 'critical' ? ' [CRITICAL]' : priority === 'high' ? ' [HIGH PRIORITY]' : ''}`]);
    if (assigned_to && assigned_to !== req.user.id) {
      await createNotification(assigned_to, 'task_assigned', 'New Task Assigned', `You have been assigned: "${title.trim()}"`, { taskId: task.id, boardId });
    }
    if (secondary_assignee && secondary_assignee !== req.user.id) {
      await createNotification(secondary_assignee, 'task_assigned', 'New Task Assigned (Secondary)', `You have been assigned as secondary: "${title.trim()}"`, { taskId: task.id, boardId });
    }
    res.status(201).json(task);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/tasks/:id
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { title, description, status, priority, due_date, assigned_to, secondary_assignee, business_value } = req.body;
    const existing = await queryGet('SELECT * FROM tasks WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Task not found' });
    if (assigned_to !== undefined && assigned_to !== existing.assigned_to) {
      if (!await canAssignTasks(req.user, existing.board_id || 1)) return res.status(403).json({ error: 'Only the admin or board leader can assign tasks' });
    }

    const changes = [];
    if (status && status !== existing.status) {
      const labels = { todo: 'To Do', in_progress: 'In Progress', done: 'Done' };
      changes.push(`moved from "${labels[existing.status]}" to "${labels[status]}"`);
    }
    if (title && title !== existing.title) changes.push(`title changed to "${title}"`);
    if (description !== undefined && description !== existing.description) changes.push('description updated');
    if (priority && priority !== existing.priority) {
      const pLabels = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };
      changes.push(`priority changed from ${pLabels[existing.priority] || existing.priority} to ${pLabels[priority] || priority}`);
    }
    if (due_date !== undefined && due_date !== existing.due_date) changes.push(due_date ? `due date set to ${due_date}` : 'due date removed');
    if (assigned_to !== undefined && assigned_to !== existing.assigned_to) {
      if (assigned_to) {
        const assignee = await queryGet('SELECT display_name FROM users WHERE id = ?', [assigned_to]);
        changes.push(`assigned to ${assignee ? assignee.display_name : 'unknown'}`);
      } else {
        changes.push('unassigned');
      }
    }
    if (secondary_assignee !== undefined && secondary_assignee !== existing.secondary_assignee) {
      if (secondary_assignee) {
        const assignee = await queryGet('SELECT display_name FROM users WHERE id = ?', [secondary_assignee]);
        changes.push(`secondary assignee set to ${assignee ? assignee.display_name : 'unknown'}`);
      } else {
        changes.push('secondary assignee removed');
      }
    }

    // Handle completion and verification
    let completedAt = existing.completed_at;
    let verificationStatus = existing.verification_status;
    let verifiedBy = existing.verified_by;
    let verifiedAt = existing.verified_at;

    if (status === 'done' && existing.status !== 'done') {
      completedAt = new Date().toISOString().replace('T', ' ').substring(0, 19);
      const boardId = existing.board_id || 1;
      const board = await queryGet('SELECT created_by, type FROM boards WHERE id = ?', [boardId]);
      const userRoleOnBoard = await queryGet('SELECT role FROM board_members WHERE board_id = ? AND user_id = ?', [boardId, req.user.id]);
      
      const isPersonalBoard = board && board.type === 'personal';
      const isLeaderOrAdmin = req.user.role === 'admin' || (userRoleOnBoard && userRoleOnBoard.role === 'leader');
      
      if (isPersonalBoard || isLeaderOrAdmin) {
        verificationStatus = 'verified';
        verifiedBy = req.user.id;
        verifiedAt = new Date().toISOString().replace('T', ' ').substring(0, 19);
        await createAuditEntry('task_verified', req.user.id, 'task', id, `Task "${existing.title}" verified directly`);
        
        // Trigger branch merge & delete!
        mergeTaskGitBranch(parseInt(id), boardId, req.user.id, req.user.display_name).catch(() => {});
      } else {
        verificationStatus = 'pending_evaluation';
        // Notify admin
        const adminUser = await queryGet("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
        if (adminUser) await createNotification(adminUser.id, 'task_verification', 'Task Pending Verification', `Task "${existing.title}" completed and needs verification`, { taskId: parseInt(id) });
      }
    } else if (status && status !== 'done' && existing.status === 'done') {
      completedAt = null;
      verificationStatus = null;
    }

    await runSql(
      `UPDATE tasks SET title = ?, description = ?, status = ?, priority = ?, due_date = ?, assigned_to = ?, secondary_assignee = ?, business_value = ?, completed_at = ?, verification_status = ?, verified_by = ?, verified_at = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`,
      [title || existing.title, description !== undefined ? description : existing.description, status || existing.status, priority || existing.priority || 'medium', due_date !== undefined ? (due_date || null) : existing.due_date, assigned_to !== undefined ? (assigned_to || null) : existing.assigned_to, secondary_assignee !== undefined ? (secondary_assignee || null) : existing.secondary_assignee, business_value !== undefined ? business_value : (existing.business_value || 0), completedAt, verificationStatus, verifiedBy, verifiedAt, id]
    );

    // ── Auto-create git branch when task moves to in_progress ──
    if (status === 'in_progress' && existing.status !== 'in_progress') {
      await createGitBranchForTask(parseInt(id), title || existing.title, existing.board_id || 1);
    }

    const updated = await queryGet(`SELECT t.*, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name, u2.display_name as created_by_name, u3.display_name as verified_by_name FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id LEFT JOIN users u4 ON t.secondary_assignee = u4.id LEFT JOIN users u2 ON t.created_by = u2.id LEFT JOIN users u3 ON t.verified_by = u3.id WHERE t.id = ?`, [id]);
    const action = status && status !== existing.status ? 'status_changed' : 'task_updated';
    const detail = changes.length > 0 ? `Task "${updated.title}": ${changes.join(', ')}` : `Task "${updated.title}" was reviewed/saved`;
    await runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, [existing.board_id || 1, id, req.user.id, action, detail]);
    if (assigned_to && assigned_to !== existing.assigned_to && assigned_to !== req.user.id) {
      await createNotification(assigned_to, 'task_assigned', 'Task Assigned to You', `"${updated.title}" has been assigned to you`, { taskId: parseInt(id) });
    }
    if (secondary_assignee && secondary_assignee !== existing.secondary_assignee && secondary_assignee !== req.user.id) {
      await createNotification(secondary_assignee, 'task_assigned', 'Task Assigned (Secondary)', `"${updated.title}" has been assigned to you as secondary`, { taskId: parseInt(id) });
    }
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/tasks/:id/verify
router.put('/:id/verify', async (req, res) => {
  try {
    if (req.user.role !== 'admin' && req.user.role !== 'verifier') return res.status(403).json({ error: 'Access denied' });
    const { id } = req.params;
    const task = await queryGet('SELECT * FROM tasks WHERE id = ?', [id]);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.verification_status !== 'pending_evaluation') return res.status(400).json({ error: 'Task is not pending evaluation' });
    await runSql(`UPDATE tasks SET verification_status = 'verified', verified_by = ?, verified_at = datetime('now', 'localtime') WHERE id = ?`, [req.user.id, id]);
    if (task.assigned_to) {
      await createNotification(task.assigned_to, 'task_verified', 'Task Verified ✓', `Your task "${task.title}" has been verified`, { taskId: parseInt(id) });
      const assignee = await queryGet('SELECT username FROM users WHERE id = ?', [task.assigned_to]);
      if (assignee) {
        const emailTo = assignee.username.includes('@') ? assignee.username : `${assignee.username}@example.com`;
        sendEmail(
          emailTo,
          '✅ Task Verified',
          `Great job! Your task "${task.title}" has been verified by ${req.user.display_name}.`,
          `<p>Great job! Your task <strong>"${task.title}"</strong> has been verified by ${req.user.display_name}.</p>`
        );
      }
    }
    await createAuditEntry('task_verified', req.user.id, 'task', parseInt(id), `Task "${task.title}" verified`);
    await runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, [task.board_id, id, req.user.id, 'task_verified', `Task "${task.title}" verified by ${req.user.display_name}`]);
    
    // Trigger branch merge & delete!
    mergeTaskGitBranch(parseInt(id), task.board_id, req.user.id, req.user.display_name).catch(() => {});

    res.json(await queryGet(`SELECT t.*, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name, u3.display_name as verified_by_name FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id LEFT JOIN users u4 ON t.secondary_assignee = u4.id LEFT JOIN users u3 ON t.verified_by = u3.id WHERE t.id = ?`, [id]));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/tasks/:id/send-back
router.put('/:id/send-back', async (req, res) => {
  try {
    if (req.user.role !== 'admin' && req.user.role !== 'verifier') return res.status(403).json({ error: 'Access denied' });
    const { id } = req.params;
    const { comments } = req.body;
    const task = await queryGet('SELECT * FROM tasks WHERE id = ?', [id]);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    await runSql(`UPDATE tasks SET verification_status = 'sent_back', verified_by = ?, verified_at = datetime('now', 'localtime'), verifier_comments = ?, status = 'in_progress', completed_at = NULL WHERE id = ?`, [req.user.id, comments || '', id]);
    if (task.assigned_to) {
      await createNotification(task.assigned_to, 'task_sent_back', 'Task Sent Back for Revision', `Your task "${task.title}" needs revisions: ${comments || 'See comments'}`, { taskId: parseInt(id), comments });
      const assignee = await queryGet('SELECT username FROM users WHERE id = ?', [task.assigned_to]);
      if (assignee) {
        const emailTo = assignee.username.includes('@') ? assignee.username : `${assignee.username}@example.com`;
        sendEmail(
          emailTo,
          '⚠️ Task Needs Revision',
          `Your task "${task.title}" was sent back by ${req.user.display_name} for revisions.\n\nComments: ${comments || 'No comments provided.'}`,
          `<p>Your task <strong>"${task.title}"</strong> was sent back by ${req.user.display_name} for revisions.</p><blockquote>${comments || 'No comments provided.'}</blockquote>`
        );
      }
    }
    await createAuditEntry('task_sent_back', req.user.id, 'task', parseInt(id), `Task "${task.title}" sent back`, { comments });
    await runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, [task.board_id, id, req.user.id, 'task_sent_back', `Task "${task.title}" sent back: ${comments || 'No comments'}`]);
    res.json(await queryGet(`SELECT t.*, u1.display_name as assigned_to_name FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id WHERE t.id = ?`, [id]));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/tasks/:id/assign-verifier
router.put('/:id/assign-verifier', async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
    const { id } = req.params;
    const { verifier_id } = req.body;
    const task = await queryGet('SELECT * FROM tasks WHERE id = ?', [id]);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    await runSql('INSERT INTO task_verifications (task_id, assigned_by, assigned_to, status) VALUES (?, ?, ?, ?)', [id, req.user.id, verifier_id, 'pending']);
    await createNotification(verifier_id, 'verification_request', 'Verification Request', `Please verify task: "${task.title}"`, { taskId: parseInt(id) });
    await createAuditEntry('verifier_assigned', req.user.id, 'task', parseInt(id), `Verifier assigned to task "${task.title}"`);
    res.json({ message: 'Verifier assigned' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/tasks/:id
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const existing = await queryGet('SELECT * FROM tasks WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Task not found' });
    await runSql(`INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`, [existing.board_id || 1, id, req.user.id, 'task_deleted', `Task "${existing.title}" deleted`]);
    await runSql('DELETE FROM tasks WHERE id = ?', [id]);
    res.json({ message: 'Task deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks/:id/create-git-branch — Manual trigger/retry of git branch creation
router.post('/:id/create-git-branch', async (req, res) => {
  try {
    const { id } = req.params;
    const task = await queryGet('SELECT * FROM tasks WHERE id = ?', [id]);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    const result = await createGitBranchForTask(parseInt(id), task.title, task.board_id || 1);
    if (result.created) {
      res.json({ message: 'Git branch created', branch: result.branchName, result: result.result });
    } else if (result.reason === 'git_not_configured') {
      res.status(400).json({ error: 'Git integration is not configured for this board' });
    } else {
      res.status(502).json({ error: 'Failed to create git branch', branch: result.branchName, details: result.error });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Subtasks ──
router.get('/:id/subtasks', async (req, res) => {
  try {
    res.json(await queryAll('SELECT * FROM subtasks WHERE task_id = ? ORDER BY sort_order ASC, id ASC', [req.params.id]));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/:id/subtasks', async (req, res) => {
  try {
    const { title } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: 'Subtask title is required' });
    const task = await queryGet('SELECT * FROM tasks WHERE id = ?', [req.params.id]);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    const maxOrder = await queryGet('SELECT MAX(sort_order) as mx FROM subtasks WHERE task_id = ?', [req.params.id]);
    const result = await runSql('INSERT INTO subtasks (task_id, title, sort_order) VALUES (?, ?, ?)', [req.params.id, title.trim(), (maxOrder?.mx || 0) + 1]);
    res.status(201).json(await queryGet('SELECT * FROM subtasks WHERE id = ?', [result.lastInsertRowid]));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/:taskId/subtasks/:subtaskId', async (req, res) => {
  try {
    const { completed, title } = req.body;
    const { subtaskId } = req.params;
    const sub = await queryGet('SELECT * FROM subtasks WHERE id = ?', [subtaskId]);
    if (!sub) return res.status(404).json({ error: 'Subtask not found' });
    if (completed !== undefined) await runSql('UPDATE subtasks SET completed = ? WHERE id = ?', [completed ? 1 : 0, subtaskId]);
    if (title !== undefined) await runSql('UPDATE subtasks SET title = ? WHERE id = ?', [title.trim(), subtaskId]);
    await runSql("UPDATE tasks SET updated_at = datetime('now', 'localtime') WHERE id = ?", [sub.task_id]);
    res.json(await queryGet('SELECT * FROM subtasks WHERE id = ?', [subtaskId]));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/:taskId/subtasks/:subtaskId', async (req, res) => {
  try {
    await runSql('DELETE FROM subtasks WHERE id = ?', [req.params.subtaskId]);
    res.json({ message: 'Subtask deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/tasks/backup-now
router.post('/backup-now', async (req, res) => {
  try {
    const { runEndOfDayBackups } = require('../scheduler/eod-backups');
    await runEndOfDayBackups();
    res.json({ success: true, message: 'End-of-day backups completed manually.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
