const express = require('express');
const router = express.Router();
const { queryAll } = require('../db/init');

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
});

// GET /api/logs — all logs, optional ?date=YYYY-MM-DD&board_id=1
router.get('/', async (req, res) => {
  try {
    const { date, board_id } = req.query;
    const isAdmin = req.user.username === 'admin';

    let query = `
      SELECT al.*, u.display_name as user_name
      FROM activity_logs al
      LEFT JOIN users u ON al.user_id = u.id
      WHERE 1=1
    `;
    const params = [];

    if (!isAdmin) {
      query += ' AND al.board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)';
      params.push(req.user.id);
    }

    if (board_id) {
      query += " AND al.board_id = ?";
      params.push(board_id);
    }

    if (date) {
      query += " AND date(al.timestamp) = date(?)";
      params.push(date);
    }

    query += ' ORDER BY al.timestamp DESC LIMIT 200';

    const logs = await queryAll(query, params);
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/logs/today — today's logs only, optional ?board_id=1
router.get('/today', async (req, res) => {
  try {
    const { board_id } = req.query;
    const isAdmin = req.user.username === 'admin';

    let query = `
      SELECT al.*, u.display_name as user_name
      FROM activity_logs al
      LEFT JOIN users u ON al.user_id = u.id
      WHERE date(al.timestamp) = date('now', 'localtime')
    `;
    const params = [];

    if (!isAdmin) {
      query += ' AND al.board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)';
      params.push(req.user.id);
    }

    if (board_id) {
      query += " AND al.board_id = ?";
      params.push(board_id);
    }

    query += ' ORDER BY al.timestamp DESC';

    const logs = await queryAll(query, params);
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/logs/task/:taskId — all logs for a specific task (chronological)
router.get('/task/:taskId', async (req, res) => {
  try {
    const isAdmin = req.user.username === 'admin';
    let query = `
      SELECT al.*, u.display_name as user_name
      FROM activity_logs al
      LEFT JOIN users u ON al.user_id = u.id
      WHERE al.task_id = ?
    `;
    const params = [req.params.taskId];

    if (!isAdmin) {
      query += ' AND al.board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)';
      params.push(req.user.id);
    }

    query += ' ORDER BY al.timestamp ASC';

    const logs = await queryAll(query, params);
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
