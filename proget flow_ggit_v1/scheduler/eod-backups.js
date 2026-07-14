const cron = require('node-cron');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { queryAll, queryGet } = require('../db/init');

let backupJob = null;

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
 * Iterates through all in_progress tasks with git branches and backups their workspaces.
 */
async function runEndOfDayBackups() {
  console.log('💾 Running Daily End-of-Day Workspace Backups...');
  try {
    // Get all tasks currently in progress
    const activeTasks = await queryAll(`
      SELECT t.id, t.title, t.git_branch, t.board_id, t.assigned_to, t.secondary_assignee,
             b.git_server_url, b.repo_path
      FROM tasks t
      JOIN boards b ON t.board_id = b.id
      WHERE t.status = 'in_progress' AND t.git_branch IS NOT NULL
    `);

    if (activeTasks.length === 0) {
      console.log('💾 No active task branches found to backup today.');
      return;
    }

    for (const task of activeTasks) {
      const baseUrl = task.git_server_url.replace(/\/+$/, '');
      const listUsers = [];

      if (task.assigned_to) {
        const u = await queryGet('SELECT username FROM users WHERE id = ?', [task.assigned_to]);
        if (u) listUsers.push(u.username);
      }
      if (task.secondary_assignee) {
        const u = await queryGet('SELECT username FROM users WHERE id = ?', [task.secondary_assignee]);
        if (u) listUsers.push(u.username);
      }

      for (const username of listUsers) {
        console.log(`💾 Backing up workspace for user "${username}" on task branch "${task.git_branch}"...`);
        try {
          const res = await httpRequest(`${baseUrl}/workspace/backup`, 'POST', {
            repoPath: task.repo_path,
            username,
            branchName: task.git_branch,
            taskTitle: task.title
          });
          if (res.success) {
            console.log(`   ✓ User "${username}" workspace backup status: Committed=${res.committed}, Pushed=${res.pushed}`);
          } else {
            console.error(`   ✗ User "${username}" workspace backup failed: ${res.message}`);
          }
        } catch (err) {
          console.error(`   ✗ Error communicating with Git Agent for user "${username}":`, err.message);
        }
      }
    }
    console.log('💾 Daily End-of-Day Workspace Backups completed.');
  } catch (err) {
    console.error('❌ runEndOfDayBackups error:', err);
  }
}

/**
 * Start the daily EOD backup cron job (scheduled for 11:30 PM)
 */
function startEodBackupCron() {
  if (backupJob) {
    backupJob.stop();
  }
  // Run every day at 11:30 PM (23:30)
  backupJob = cron.schedule('30 23 * * *', () => {
    runEndOfDayBackups();
  });
  console.log('💾 Scheduled daily end-of-day backups for 11:30 PM');
}

module.exports = {
  startEodBackupCron,
  runEndOfDayBackups
};
