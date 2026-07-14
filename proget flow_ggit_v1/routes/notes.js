const express = require('express');
const router = express.Router();
const { queryAll, queryGet, runSql } = require('../db/init');

// Auth middleware
router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
});

// GET /api/notes — list all notes by task_id or board_id
router.get('/', async (req, res) => {
  try {
    const { task_id, board_id } = req.query;
    let query = `
      SELECT n.*, u.display_name as user_name, u.username
      FROM task_notes n
      LEFT JOIN users u ON n.user_id = u.id
    `;
    const params = [];
    if (task_id) {
      query += ` WHERE n.task_id = ?`;
      params.push(task_id);
    } else if (board_id) {
      query += ` LEFT JOIN tasks t ON n.task_id = t.id WHERE t.board_id = ?`;
      params.push(board_id);
    } else {
      return res.json([]);
    }
    query += ` ORDER BY n.created_at ASC`;
    const notes = await queryAll(query, params);
    res.json(notes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/notes — create a note
router.post('/', async (req, res) => {
  try {
    const { task_id, content } = req.body;

    if (!task_id) {
      return res.status(400).json({ error: 'task_id is required' });
    }
    if (!content || !content.trim()) {
      return res.status(400).json({ error: 'Note content is required' });
    }

    // Verify task exists
    const task = await queryGet('SELECT * FROM tasks WHERE id = ?', [task_id]);
    if (!task) return res.status(404).json({ error: 'Task not found' });

    const result = await runSql(
      `INSERT INTO task_notes (task_id, user_id, content) VALUES (?, ?, ?)`,
      [task_id, req.user.id, content.trim()]
    );

    const note = await queryGet(`
      SELECT n.*, u.display_name as user_name, u.username
      FROM task_notes n
      LEFT JOIN users u ON n.user_id = u.id
      WHERE n.id = ?
    `, [result.lastInsertRowid]);

    // Log the action
    await runSql(
      `INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)`,
      [task.board_id || 1, task_id, req.user.id, 'note_added', `Note added to task "${task.title}"`]
    );

    res.status(201).json(note);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/notes/:noteId — edit a note (only author or admin)
router.put('/:noteId', async (req, res) => {
  try {
    const { noteId } = req.params;
    const { content } = req.body;

    if (!content || !content.trim()) {
      return res.status(400).json({ error: 'Note content is required' });
    }

    const note = await queryGet('SELECT * FROM task_notes WHERE id = ?', [noteId]);
    if (!note) return res.status(404).json({ error: 'Note not found' });

    // Only note author or admin can edit
    const isAdmin = req.user.role === 'admin';
    if (note.user_id !== req.user.id && !isAdmin) {
      return res.status(403).json({ error: 'Only the note author or admin can edit this note' });
    }

    await runSql(
      `UPDATE task_notes SET content = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`,
      [content.trim(), noteId]
    );

    const updated = await queryGet(`
      SELECT n.*, u.display_name as user_name, u.username
      FROM task_notes n
      LEFT JOIN users u ON n.user_id = u.id
      WHERE n.id = ?
    `, [noteId]);

    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/notes/:noteId — delete a note (only author or admin)
router.delete('/:noteId', async (req, res) => {
  try {
    const { noteId } = req.params;

    const note = await queryGet('SELECT n.*, t.title as task_title, t.board_id FROM task_notes n LEFT JOIN tasks t ON n.task_id = t.id WHERE n.id = ?', [noteId]);
    if (!note) return res.status(404).json({ error: 'Note not found' });

    // Only note author or admin can delete
    const isAdmin = req.user.role === 'admin';
    if (note.user_id !== req.user.id && !isAdmin) {
      return res.status(403).json({ error: 'Only the note author or admin can delete this note' });
    }

    await runSql('DELETE FROM task_notes WHERE id = ?', [noteId]);
    res.json({ message: 'Note deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
