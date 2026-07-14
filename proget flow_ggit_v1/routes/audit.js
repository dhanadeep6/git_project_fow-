const express = require('express');
const router = express.Router();
const { queryAll, queryGet } = require('../db/init');

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  next();
});

// GET /api/audit
router.get('/', async (req, res) => {
  try {
    const { event_type, user_id, from_date, to_date, limit } = req.query;
    let query = `SELECT a.*, u.display_name as actor_name FROM audit_log a LEFT JOIN users u ON a.actor_id = u.id WHERE 1=1`;
    const params = [];
    if (event_type) { query += ' AND a.event_type = ?'; params.push(event_type); }
    if (user_id) { query += ' AND a.actor_id = ?'; params.push(user_id); }
    if (from_date) { query += ' AND date(a.timestamp) >= date(?)'; params.push(from_date); }
    if (to_date) { query += ' AND date(a.timestamp) <= date(?)'; params.push(to_date); }
    query += ' ORDER BY a.timestamp DESC LIMIT ?';
    params.push(parseInt(limit) || 200);
    res.json(await queryAll(query, params));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
