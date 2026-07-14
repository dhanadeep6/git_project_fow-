const express = require('express');
const router = express.Router();
const { queryAll, queryGet } = require('../db/init');

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
});

router.get('/', async (req, res) => {
  try {
    const { start, end, userId } = req.query;
    const targetStart = start || new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const targetEnd = end || new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    const isAdmin = req.user.role === 'admin';
    const currentUserId = req.user.id;

    // Fetch the divisions this user reviews
    const reviewerDivisions = await queryAll('SELECT division FROM division_reviewers WHERE user_id = ?', [currentUserId]);
    const isReviewer = reviewerDivisions.length > 0;
    const divisions = reviewerDivisions.map(r => r.division);

    // Determine target userId filter with auth check
    let filterUserId = null;
    if (userId) {
      const parsedId = parseInt(userId);
      if (isAdmin) {
        filterUserId = parsedId;
      } else if (isReviewer) {
        if (parsedId === currentUserId) {
          filterUserId = parsedId;
        } else {
          // Verify if user is member of a board in the reviewer's divisions
          const isMember = await queryGet(`
            SELECT 1 FROM board_members bm
            JOIN boards b ON bm.board_id = b.id
            WHERE bm.user_id = ? AND b.division IN (${divisions.map(() => '?').join(',')})
            LIMIT 1
          `, [parsedId, ...divisions]);
          if (isMember) {
            filterUserId = parsedId;
          } else {
            return res.status(403).json({ error: 'Not authorized to view this user\'s calendar' });
          }
        }
      } else {
        filterUserId = currentUserId;
      }
    }

    // 1. Fetch Tasks
    let taskQuery = '';
    let taskParams = [];

    if (isAdmin) {
      if (filterUserId) {
        taskQuery = `
          SELECT t.*, b.name as board_name, b.division, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name
          FROM tasks t
          JOIN boards b ON t.board_id = b.id
          LEFT JOIN users u1 ON t.assigned_to = u1.id
          LEFT JOIN users u4 ON t.secondary_assignee = u4.id
          WHERE (t.assigned_to = ? OR t.secondary_assignee = ?)
            AND t.due_date >= ? AND t.due_date <= ?
        `;
        taskParams = [filterUserId, filterUserId, targetStart, targetEnd];
      } else {
        taskQuery = `
          SELECT t.*, b.name as board_name, b.division, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name
          FROM tasks t
          JOIN boards b ON t.board_id = b.id
          LEFT JOIN users u1 ON t.assigned_to = u1.id
          LEFT JOIN users u4 ON t.secondary_assignee = u4.id
          WHERE t.due_date >= ? AND t.due_date <= ?
        `;
        taskParams = [targetStart, targetEnd];
      }
    } else if (isReviewer) {
      if (filterUserId) {
        taskQuery = `
          SELECT t.*, b.name as board_name, b.division, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name
          FROM tasks t
          JOIN boards b ON t.board_id = b.id
          LEFT JOIN users u1 ON t.assigned_to = u1.id
          LEFT JOIN users u4 ON t.secondary_assignee = u4.id
          WHERE (t.assigned_to = ? OR t.secondary_assignee = ?)
            AND t.due_date >= ? AND t.due_date <= ?
        `;
        taskParams = [filterUserId, filterUserId, targetStart, targetEnd];
      } else {
        taskQuery = `
          SELECT t.*, b.name as board_name, b.division, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name
          FROM tasks t
          JOIN boards b ON t.board_id = b.id
          LEFT JOIN users u1 ON t.assigned_to = u1.id
          LEFT JOIN users u4 ON t.secondary_assignee = u4.id
          WHERE (t.assigned_to = ? OR t.secondary_assignee = ? OR b.division IN (${divisions.map(() => '?').join(',')}))
            AND t.due_date >= ? AND t.due_date <= ?
        `;
        taskParams = [currentUserId, currentUserId, ...divisions, targetStart, targetEnd];
      }
    } else {
      taskQuery = `
        SELECT t.*, b.name as board_name, b.division, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name
        FROM tasks t
        JOIN boards b ON t.board_id = b.id
        LEFT JOIN users u1 ON t.assigned_to = u1.id
        LEFT JOIN users u4 ON t.secondary_assignee = u4.id
        WHERE (t.assigned_to = ? OR t.secondary_assignee = ?)
          AND t.due_date >= ? AND t.due_date <= ?
      `;
      taskParams = [currentUserId, currentUserId, targetStart, targetEnd];
    }

    const tasks = await queryAll(taskQuery, taskParams);

    // 2. Fetch Projects (Boards)
    let boardQuery = '';
    let boardParams = [];

    if (isAdmin) {
      boardQuery = `
        SELECT b.id, b.name, b.description, b.division, b.planned_start_date, b.planned_end_date, b.extended_end_date, b.delay_reason
        FROM boards b
        WHERE b.status = 'active' AND (
          (b.planned_start_date >= ? AND b.planned_start_date <= ?) OR
          (b.planned_end_date >= ? AND b.planned_end_date <= ?) OR
          (b.extended_end_date >= ? AND b.extended_end_date <= ?) OR
          (b.planned_start_date <= ? AND (b.planned_end_date >= ? OR b.extended_end_date >= ?))
        )
      `;
      boardParams = [targetStart, targetEnd, targetStart, targetEnd, targetStart, targetEnd, targetStart, targetEnd, targetEnd];
    } else if (isReviewer) {
      boardQuery = `
        SELECT DISTINCT b.id, b.name, b.description, b.division, b.planned_start_date, b.planned_end_date, b.extended_end_date, b.delay_reason
        FROM boards b
        LEFT JOIN board_members bm ON b.id = bm.board_id
        WHERE b.status = 'active' 
          AND (bm.user_id = ? OR b.division IN (${divisions.map(() => '?').join(',')}))
          AND (
            (b.planned_start_date >= ? AND b.planned_start_date <= ?) OR
            (b.planned_end_date >= ? AND b.planned_end_date <= ?) OR
            (b.extended_end_date >= ? AND b.extended_end_date <= ?) OR
            (b.planned_start_date <= ? AND (b.planned_end_date >= ? OR b.extended_end_date >= ?))
          )
      `;
      boardParams = [currentUserId, ...divisions, targetStart, targetEnd, targetStart, targetEnd, targetStart, targetEnd, targetStart, targetEnd, targetEnd];
    } else {
      boardQuery = `
        SELECT DISTINCT b.id, b.name, b.description, b.division, b.planned_start_date, b.planned_end_date, b.extended_end_date, b.delay_reason
        FROM boards b
        JOIN board_members bm ON b.id = bm.board_id
        WHERE b.status = 'active' AND bm.user_id = ?
          AND (
            (b.planned_start_date >= ? AND b.planned_start_date <= ?) OR
            (b.planned_end_date >= ? AND b.planned_end_date <= ?) OR
            (b.extended_end_date >= ? AND b.extended_end_date <= ?) OR
            (b.planned_start_date <= ? AND (b.planned_end_date >= ? OR b.extended_end_date >= ?))
          )
      `;
      boardParams = [currentUserId, targetStart, targetEnd, targetStart, targetEnd, targetStart, targetEnd, targetStart, targetEnd, targetEnd];
    }

    const boards = await queryAll(boardQuery, boardParams);

    // 3. Fetch allowed users list for dropdown
    let allowedUsers = [];
    if (isAdmin) {
      allowedUsers = await queryAll('SELECT id, display_name, role FROM users');
    } else if (isReviewer) {
      allowedUsers = await queryAll(`
        SELECT DISTINCT u.id, u.display_name, u.role
        FROM users u
        JOIN board_members bm ON u.id = bm.user_id
        JOIN boards b ON bm.board_id = b.id
        WHERE b.division IN (${divisions.map(() => '?').join(',')}) OR u.id = ?
      `, [...divisions, currentUserId]);
    } else {
      allowedUsers = [{ id: req.user.id, display_name: req.user.display_name, role: req.user.role }];
    }

    res.json({ tasks, boards, allowedUsers });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
