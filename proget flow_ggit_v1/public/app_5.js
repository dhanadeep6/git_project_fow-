// ProjectFlow - Performance Analysis Platform
let token = localStorage.getItem('pf_token');
let currentUser = null, users = [], currentBoardMembers = [], tasks = [], boards = [];
let currentBoardId = parseInt(localStorage.getItem('pf_board_id')) || 1;
let currentView = 'board', pollInterval = null, lastTasksHash = '';
let currentBoardRole = { role: null, isAdmin: false, canAssign: false };
let currentDetailTaskId = null, searchDebounce = null, notifPollInterval = null;

async function api(path, opts) {
  opts = opts || {};
  var h = { 'Content-Type': 'application/json' };
  if (token) h['Authorization'] = 'Bearer ' + token;
  var res = await fetch('/api' + path, Object.assign({}, opts, { headers: h }));
  var data = await res.json();
  if (!res.ok) { if (res.status === 401) { logout(); } throw new Error(data.error || 'Request failed'); }
  return data;
}

function toast(msg, type) {
  var c = document.getElementById('toastContainer'), el = document.createElement('div');
  el.className = 'toast ' + (type || 'success'); el.textContent = msg;
  c.appendChild(el); setTimeout(function() { el.remove() }, 4000);
}

/* ===== AUTH ===== */
document.getElementById('loginForm').addEventListener('submit', async function(e) {
  e.preventDefault();
  var u = document.getElementById('loginUsername').value.trim();
  var p = document.getElementById('loginPassword').value;
  var err = document.getElementById('loginError');
  try {
    var d = await api('/auth/login', { method: 'POST', body: JSON.stringify({ username: u, password: p }) });
    token = d.token; currentUser = d.user; localStorage.setItem('pf_token', token);
    err.textContent = ''; showApp();
  } catch(e) { err.textContent = 'Invalid username or password'; }
});

function logout() {
  api('/auth/logout', { method: 'POST' }).catch(function(){});
  token = null; currentUser = null; localStorage.removeItem('pf_token');
  stopPolling(); document.getElementById('loginPage').style.display = 'flex';
  document.getElementById('appContainer').classList.remove('active');
}
document.getElementById('logoutBtn').addEventListener('click', logout);

async function showApp() {
  document.getElementById('loginPage').style.display = 'none';
  document.getElementById('appContainer').classList.add('active');
  document.getElementById('userName').textContent = currentUser.display_name;
  document.getElementById('userAvatar').textContent = currentUser.display_name.charAt(0).toUpperCase();
  var rb = document.getElementById('userRoleBadge');
  rb.textContent = currentUser.role || 'member';
  rb.className = 'user-role-badge role-' + (currentUser.role || 'member');
  document.getElementById('navAdmin').style.display = (currentUser.role === 'admin') ? 'inline-flex' : 'none';
  users = await api('/auth/users');
  await loadBoards(); await loadBoardRole(); await loadTasks(); await loadStats();
  startPolling(); startNotifPolling(); loadNotifications();
}

async function checkSession() {
  if (!token) return;
  try { currentUser = await api('/auth/me'); showApp(); }
  catch(e) { token = null; localStorage.removeItem('pf_token'); }
}

/* ===== BOARDS ===== */
async function loadBoards() { boards = await api('/boards'); renderBoardDropdown(); }

function renderBoardDropdown() {
  var list = document.getElementById('boardDropdownList');
  list.innerHTML = boards.map(function(b) {
    var sb = b.status === 'pending_approval' ? '<span class="board-status-badge board-status-pending">Pending</span>' : '';
    var pct = b.task_count > 0 ? Math.round(((b.done_count || 0) / b.task_count) * 100) : 0;
    return '<button class="board-dropdown-item ' + (b.id === currentBoardId ? 'active' : '') + '" data-id="' + b.id + '">' +
      '<span class="board-dropdown-item-name">' + escapeHtml(b.name) + ' ' + sb + '</span>' +
      '<div class="board-dropdown-item-right"><span class="board-dropdown-item-count">' + (b.task_count || 0) + '</span>' +
      (b.ai_reports_enabled ? '<span class="board-ai-dot"></span>' : '') + '</div></button>';
  }).join('');
  list.querySelectorAll('.board-dropdown-item').forEach(function(btn) {
    btn.addEventListener('click', function() { switchBoard(parseInt(btn.dataset.id)); });
  });
  var cur = boards.find(function(b) { return b.id === currentBoardId; });
  document.getElementById('boardSelectorName').textContent = cur ? cur.name : 'Board';
  document.getElementById('boardAiBadge').style.display = (cur && cur.ai_reports_enabled) ? 'inline-flex' : 'none';
}

async function switchBoard(id) {
  currentBoardId = id; localStorage.setItem('pf_board_id', id);
  document.getElementById('boardDropdown').classList.remove('open');
  renderBoardDropdown(); await loadBoardRole(); await loadTasks(); await loadStats();
}

document.getElementById('boardSelectorBtn').addEventListener('click', function(e) {
  e.stopPropagation(); document.getElementById('boardDropdown').classList.toggle('open');
});
document.addEventListener('click', function(e) {
  if (!e.target.closest('.board-selector')) document.getElementById('boardDropdown').classList.remove('open');
  if (!e.target.closest('.notification-bell')) document.getElementById('notifDropdown').classList.remove('open');
  if (!e.target.closest('.custom-select-wrapper')) {
    document.querySelectorAll('.custom-select-dropdown').forEach(d => d.classList.remove('open'));
    document.querySelectorAll('.custom-select-trigger').forEach(d => d.classList.remove('active'));
  }
});

async function loadBoardRole() {
  try { 
    currentBoardRole = await api('/boards/' + currentBoardId + '/role'); 
    currentBoardMembers = await api('/boards/' + currentBoardId + '/members');
  }
  catch(e) { 
    currentBoardRole = { role: null, isAdmin: false, canAssign: false }; 
    currentBoardMembers = [];
  }
  var ag = document.getElementById('assigneeGroup');
  if (ag) ag.style.display = currentBoardRole.canAssign ? 'block' : 'none';
  populateAssigneeDropdown(); 
  populateFilterAssignee();
}

/* ===== NAVIGATION ===== */
var navButtons = document.querySelectorAll('.topbar-nav button');
var views = { board: 'boardView', logs: 'logsView', reports: 'reportsView', admin: 'adminView' };
navButtons.forEach(function(btn) {
  btn.addEventListener('click', function() {
    var view = btn.dataset.view;
    navButtons.forEach(function(b) { b.classList.remove('active'); });
    btn.classList.add('active');
    Object.values(views).forEach(function(v) { var el = document.getElementById(v); if (el) el.classList.remove('active'); });
    var el = document.getElementById(views[view]); if (el) el.classList.add('active');
    currentView = view;
    if (view === 'logs') loadLogs();
    if (view === 'reports') { loadReports(); loadDailyReport(); }
    if (view === 'admin') loadAdminDashboard();
  });
});

/* ===== DROPDOWNS ===== */
function populateAssigneeDropdown() {
  var sel = document.getElementById('taskAssigneeInput');
  if (!sel) return;
  sel.innerHTML = '<option value="">Unassigned</option>' + currentBoardMembers.map(function(u) { return '<option value="' + u.user_id + '">' + escapeHtml(u.display_name) + '</option>'; }).join('');
}
function populateFilterAssignee() {
  var sel = document.getElementById('filterAssignee');
  if (!sel) return;
  sel.innerHTML = '<option value="">All Assignees</option>' + currentBoardMembers.map(function(u) { return '<option value="' + u.user_id + '">' + escapeHtml(u.display_name) + '</option>'; }).join('');
}
document.getElementById('filterPriority').addEventListener('change', function() { loadTasks(); });
document.getElementById('filterAssignee').addEventListener('change', function() { loadTasks(); });
var searchInput = document.getElementById('searchInput');
searchInput.addEventListener('input', function() { clearTimeout(searchDebounce); searchDebounce = setTimeout(function() { loadTasks(); }, 300); });

/* ===== STATS ===== */
async function loadStats() {
  try {
    var s = await api('/tasks/stats?board_id=' + currentBoardId);
    document.getElementById('statTotal').textContent = s.total;
    document.getElementById('statTodo').textContent = s.todo;
    document.getElementById('statProgress').textContent = s.in_progress;
    document.getElementById('statDone').textContent = s.done;
    var oc = document.getElementById('statOverdueCard'), hc = document.getElementById('statHighCard');
    if (s.overdue > 0) { oc.style.display = 'flex'; document.getElementById('statOverdue').textContent = s.overdue; } else oc.style.display = 'none';
    if (s.high_priority > 0) { hc.style.display = 'flex'; document.getElementById('statHigh').textContent = s.high_priority; } else hc.style.display = 'none';
  } catch(e) {}
}

/* ===== TASKS ===== */
async function loadTasks(silent) {
  try {
    var q = new URLSearchParams({ board_id: currentBoardId });
    var p = document.getElementById('filterPriority'); if (p && p.value) q.set('priority', p.value);
    var a = document.getElementById('filterAssignee'); if (a && a.value) q.set('assignee', a.value);
    var s = document.getElementById('searchInput'); if (s && s.value) q.set('search', s.value);
    tasks = await api('/tasks?' + q);
    var hash = JSON.stringify(tasks.map(function(t) { return t.id + '-' + t.status + '-' + t.updated_at; }));
    if (silent && hash === lastTasksHash) return; lastTasksHash = hash;
    renderTasks();
  } catch(e) { if (!silent) toast(e.message, 'error'); }
}

function renderTasks() {
  var cols = { todo: [], in_progress: [], done: [] };
  tasks.forEach(function(t) { if (cols[t.status]) cols[t.status].push(t); });
  ['todo', 'in_progress', 'done'].forEach(function(status) {
    var bodyId = status === 'todo' ? 'bodyTodo' : status === 'in_progress' ? 'bodyProgress' : 'bodyDone';
    var countId = status === 'todo' ? 'countTodo' : status === 'in_progress' ? 'countProgress' : 'countDone';
    var body = document.getElementById(bodyId), count = document.getElementById(countId);
    count.textContent = cols[status].length;
    if (cols[status].length === 0) {
      body.innerHTML = '<div class="column-empty"><span class="material-symbols-rounded empty-icon">inbox</span><p>No tasks</p></div>';
      return;
    }
    body.innerHTML = cols[status].map(function(t) { return renderCard(t); }).join('');
    body.querySelectorAll('.task-card').forEach(function(card) { setupCardEvents(card); });
  });
}

function getPriorityDot(p) {
  var m = { low: '\u{1F7E2}', medium: '\u{1F7E1}', high: '\u{1F7E0}', critical: '\u{1F534}' };
  return m[p] || '';
}

function renderCard(t) {
  var dot = getPriorityDot(t.priority);
  var isOverdue = t.due_date && new Date(t.due_date) < new Date() && t.status !== 'done';
  var vb = '';
  if (t.verification_status === 'verified') vb = '<span class="verification-badge verified" style="font-size:0.65rem;padding:0.1rem 0.4rem">\u2713 Verified</span>';
  else if (t.verification_status === 'pending_evaluation') vb = '<span class="verification-badge pending" style="font-size:0.65rem;padding:0.1rem 0.4rem">\u23F3 Pending</span>';
  else if (t.verification_status === 'sent_back') vb = '<span class="verification-badge sent-back" style="font-size:0.65rem;padding:0.1rem 0.4rem">\u21A9 Revision</span>';
  var si = t.subtask_count > 0 ? '<span style="font-size:0.72rem;color:var(--text-muted)">\u2611 ' + t.subtask_done + '/' + t.subtask_count + '</span>' : '';
  var assignee = t.assigned_to_name
    ? '<span class="task-card-assignee"><span class="mini-avatar">' + t.assigned_to_name.charAt(0) + '</span>' + escapeHtml(t.assigned_to_name) + '</span>'
    : '<span style="font-size:0.78rem;color:var(--text-muted)">Unassigned</span>';
  return '<div class="task-card" draggable="true" data-id="' + t.id + '" data-status="' + t.status + '">' +
    '<div class="task-card-actions"><button class="edit-btn" title="Edit"><span class="material-symbols-rounded" style="font-size:0.85rem">edit</span></button><button class="delete-btn" title="Delete"><span class="material-symbols-rounded" style="font-size:0.85rem">delete</span></button></div>' +
    '<div class="task-card-title">' + dot + ' ' + escapeHtml(t.title) + '</div>' +
    (t.description ? '<div class="task-card-desc">' + escapeHtml(t.description) + '</div>' : '') +
    '<div class="task-card-meta"><div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap">' + assignee + si + vb + '</div>' +
    '<span class="task-card-time"' + (isOverdue ? ' style="color:var(--accent-rose)"' : '') + '>' +
    (t.due_date ? formatDueDate(t.due_date) : formatTime(t.updated_at)) + '</span></div></div>';
}

function setupCardEvents(card) {
  var id = parseInt(card.dataset.id);
  card.addEventListener('click', function(e) { if (!e.target.closest('.task-card-actions')) openDetailPanel(id); });
  card.querySelector('.edit-btn').addEventListener('click', function(e) { e.stopPropagation(); openModal(id); });
  card.querySelector('.delete-btn').addEventListener('click', async function(e) {
    e.stopPropagation();
    if (confirm('Delete this task?')) { await api('/tasks/' + id, { method: 'DELETE' }); toast('Task deleted'); loadTasks(); loadStats(); }
  });
  card.addEventListener('dragstart', function(e) { e.dataTransfer.setData('text/plain', id); card.classList.add('dragging'); });
  card.addEventListener('dragend', function() { card.classList.remove('dragging'); });
}

// Drag & Drop
document.querySelectorAll('.column-body').forEach(function(col) {
  col.addEventListener('dragover', function(e) { e.preventDefault(); col.closest('.column').classList.add('drag-over'); });
  col.addEventListener('dragleave', function() { col.closest('.column').classList.remove('drag-over'); });
  col.addEventListener('drop', async function(e) {
    e.preventDefault(); col.closest('.column').classList.remove('drag-over');
    var taskId = e.dataTransfer.getData('text/plain'), status = col.closest('.column').dataset.status;
    var originalCard = document.querySelector('.task-card[data-id="' + taskId + '"]');
    var originalStatus = originalCard ? originalCard.dataset.status : null;
    if (originalStatus === status) return;
    try { 
      await api('/tasks/' + taskId, { method: 'PUT', body: JSON.stringify({ status: status }) }); 
      await loadTasks(); 
      loadStats(); 
      if (status === 'done') {
        var card = document.querySelector('.task-card[data-id="' + taskId + '"]');
        if (card) {
          card.classList.add('just-completed');
          var icon = document.createElement('span');
          icon.className = 'material-symbols-rounded completion-icon';
          icon.textContent = 'check_circle';
          card.appendChild(icon);
          setTimeout(function() { card.classList.remove('just-completed'); if(icon.parentNode) icon.parentNode.removeChild(icon); }, 1600);
        }
      }
    }
    catch(err) { toast(err.message, 'error'); }
  });
});

// Polling
function startPolling() { stopPolling(); pollInterval = setInterval(function() { if (currentView === 'board') { loadTasks(true); loadStats(); } }, 8000); }
function stopPolling() { if (pollInterval) clearInterval(pollInterval); }

/* ===== TASK MODAL ===== */
var taskModal = document.getElementById('taskModal');
var boardModal = document.getElementById('boardModal');
var noteEditModal = document.getElementById('noteEditModal');
var detailPanel = document.getElementById('detailPanel');
var detailOverlay = document.getElementById('detailOverlay');

document.getElementById('addTaskBtn').addEventListener('click', function() { openModal(); });
document.getElementById('cancelModalBtn').addEventListener('click', closeModal);

function openModal(editId) {
  document.getElementById('taskForm').reset();
  document.getElementById('taskId').value = editId || '';
  document.getElementById('modalTitle').textContent = editId ? 'Edit Task' : 'New Task';
  document.getElementById('saveTaskBtn').textContent = editId ? 'Update Task' : 'Create Task';
  if (editId) {
    var t = tasks.find(function(x) { return x.id === editId; });
    if (t) {
      document.getElementById('taskTitleInput').value = t.title;
      document.getElementById('taskDescInput').value = t.description || '';
      document.getElementById('taskStatusInput').value = t.status;
      document.getElementById('taskPriorityInput').value = t.priority || 'medium';
      if (currentBoardRole.canAssign) document.getElementById('taskAssigneeInput').value = t.assigned_to || '';
      document.getElementById('taskDueDateInput').value = t.due_date || '';
    }
  } else {
    document.getElementById('taskAssigneeInput').value = ''; // Reset assignee for new tasks
  }
  taskModal.classList.add('active');
  document.getElementById('taskTitleInput').focus();
}
function closeModal() { taskModal.classList.remove('active'); }

document.getElementById('taskForm').addEventListener('submit', async function(e) {
  e.preventDefault();
  var id = document.getElementById('taskId').value;
  var body = { title: document.getElementById('taskTitleInput').value.trim(), description: document.getElementById('taskDescInput').value, status: document.getElementById('taskStatusInput').value, priority: document.getElementById('taskPriorityInput').value, assigned_to: document.getElementById('taskAssigneeInput').value || null, due_date: document.getElementById('taskDueDateInput').value || null, board_id: currentBoardId };
  try {
    if (id) { await api('/tasks/' + id, { method: 'PUT', body: JSON.stringify(body) }); toast('Task updated'); }
    else { await api('/tasks', { method: 'POST', body: JSON.stringify(body) }); toast('Task created'); }
    closeModal(); loadTasks(); loadStats();
  } catch(err) { toast(err.message, 'error'); }
});

/* ===== BOARD MODAL ===== */
document.getElementById('newBoardBtn').addEventListener('click', function() { openBoardModal(); });
document.getElementById('boardSettingsBtn').addEventListener('click', function() { openBoardModal(currentBoardId); });
document.getElementById('cancelBoardModalBtn').addEventListener('click', closeBoardModal);

function openBoardModal(editId) {
  document.getElementById('boardForm').reset();
  document.getElementById('boardFormId').value = editId || '';
  document.getElementById('boardModalTitle').textContent = editId ? 'Project Settings' : 'New Project';
  document.getElementById('saveBoardBtn').textContent = editId ? 'Save Settings' : 'Create Project';
  document.getElementById('deleteBoardBtn').style.display = (editId && editId !== 1) ? 'inline-flex' : 'none';
  if (editId) {
    var b = boards.find(function(x) { return x.id === editId; });
    if (b) {
      document.getElementById('boardNameInput').value = b.name;
      document.getElementById('boardDescInput').value = b.description || '';
      document.getElementById('boardReportTimeInput').value = b.report_time || '23:30';
      document.getElementById('boardAiToggle').checked = !!b.ai_reports_enabled;
      document.getElementById('boardStartDate').value = b.planned_start_date || '';
      document.getElementById('boardEndDate').value = b.planned_end_date || '';
    }
  }
  renderMemberPicker(editId); boardModal.classList.add('active');
  document.getElementById('boardDropdown').classList.remove('open');
}
function closeBoardModal() { boardModal.classList.remove('active'); }

let selectedBoardMembers = [];
function renderMemberPicker(boardId) {
  selectedBoardMembers = [];
  if (boardId) {
    api('/boards/' + boardId + '/members').then(function(members) {
      selectedBoardMembers = members.map(m => m.user_id);
      updateMemberDropdownUI();
    }).catch(function() {});
  }
  updateMemberDropdownUI();
}

function updateMemberDropdownUI() {
  var dd = document.getElementById('boardMemberDropdown');
  var disp = document.getElementById('selectedMembersDisplay');
  var trigger = document.getElementById('boardMemberLabel');
  dd.innerHTML = users.map(function(u) {
    var isAdmin = u.role === 'admin';
    if (isAdmin && !selectedBoardMembers.includes(u.id)) selectedBoardMembers.push(u.id);
    var isSelected = selectedBoardMembers.includes(u.id);
    return '<div class="custom-select-option ' + (isSelected ? 'selected' : '') + '" onclick="toggleBoardMember(' + u.id + ', ' + isAdmin + ')"><div class="custom-select-checkbox"></div><div class="custom-select-avatar">' + u.display_name.charAt(0) + '</div><span class="custom-select-text">' + escapeHtml(u.display_name) + '</span>' + (isAdmin ? '<span class="custom-select-badge">Admin</span>' : '') + '</div>';
  }).join('');
  disp.innerHTML = users.filter(u => selectedBoardMembers.includes(u.id)).map(function(u) {
    var isAdmin = u.role === 'admin';
    return '<div class="selected-member-chip ' + (isAdmin ? 'leader' : '') + '"><div class="selected-member-chip-avatar">' + u.display_name.charAt(0) + '</div><span>' + escapeHtml(u.display_name) + '</span>' + (isAdmin ? '' : '<div class="selected-member-chip-remove" onclick="toggleBoardMember(' + u.id + ', false)"><span class="material-symbols-rounded">close</span></div>') + '</div>';
  }).join('');
  trigger.textContent = selectedBoardMembers.length ? selectedBoardMembers.length + ' selected' : 'Select members...';
}

window.toggleBoardMember = function(userId, isAdmin) {
  if (isAdmin) return;
  var idx = selectedBoardMembers.indexOf(userId);
  if (idx > -1) selectedBoardMembers.splice(idx, 1);
  else selectedBoardMembers.push(userId);
  updateMemberDropdownUI();
};

document.getElementById('boardMemberTrigger').onclick = function(e) {
  e.stopPropagation();
  var dd = document.getElementById('boardMemberDropdown');
  var isOpen = dd.classList.contains('open');
  document.querySelectorAll('.custom-select-dropdown').forEach(d => d.classList.remove('open'));
  document.querySelectorAll('.custom-select-trigger').forEach(d => d.classList.remove('active'));
  if (!isOpen) { dd.classList.add('open'); this.classList.add('active'); }
};

document.getElementById('boardForm').addEventListener('submit', async function(e) {
  e.preventDefault();
  var id = document.getElementById('boardFormId').value;
  var members = selectedBoardMembers;
  var body = { name: document.getElementById('boardNameInput').value.trim(), description: document.getElementById('boardDescInput').value, report_time: document.getElementById('boardReportTimeInput').value, ai_reports_enabled: document.getElementById('boardAiToggle').checked, members: members, planned_start_date: document.getElementById('boardStartDate').value || null, planned_end_date: document.getElementById('boardEndDate').value || null };
  try {
    if (id) { await api('/boards/' + id, { method: 'PUT', body: JSON.stringify(body) }); toast('Project updated'); }
    else { var nb = await api('/boards', { method: 'POST', body: JSON.stringify(body) }); toast(nb.status === 'pending_approval' ? 'Project submitted for approval' : 'Project created'); currentBoardId = nb.id; localStorage.setItem('pf_board_id', nb.id); }
    closeBoardModal(); await loadBoards(); await loadBoardRole(); await loadTasks(); await loadStats();
  } catch(err) { toast(err.message, 'error'); }
});

document.getElementById('deleteBoardBtn').addEventListener('click', async function() {
  if (!confirm('Delete this project? Tasks will be moved to General.')) return;
  try { await api('/boards/' + document.getElementById('boardFormId').value, { method: 'DELETE' }); toast('Project deleted'); currentBoardId = 1; localStorage.setItem('pf_board_id', 1); closeBoardModal(); await loadBoards(); await loadTasks(); await loadStats(); }
  catch(err) { toast(err.message, 'error'); }
});
document.getElementById('boardAiToggle').addEventListener('change', function() { document.getElementById('boardAiToggleLabel').textContent = this.checked ? 'Enabled' : 'Disabled'; });

/* ===== DETAIL PANEL ===== */
function openDetailPanel(taskId) { currentDetailTaskId = taskId; loadDetailPanel(taskId); detailPanel.classList.add('open'); detailOverlay.classList.add('open'); }
function closeDetailPanel() { detailPanel.classList.remove('open'); detailOverlay.classList.remove('open'); currentDetailTaskId = null; }
detailOverlay.addEventListener('click', closeDetailPanel);
document.getElementById('detailCloseBtn').addEventListener('click', closeDetailPanel);
document.getElementById('detailEditBtn').addEventListener('click', function() { if (currentDetailTaskId) { closeDetailPanel(); openModal(currentDetailTaskId); } });

async function loadDetailPanel(taskId) {
  var t = tasks.find(function(x) { return x.id === taskId; });
  if (!t) { try { var all = await api('/tasks?board_id=' + currentBoardId); t = all.find(function(x) { return x.id === taskId; }); } catch(e) { return; } }
  if (!t) return;
  document.getElementById('detailTitle').textContent = t.title;
  var sl = { todo: 'To Do', in_progress: 'In Progress', done: 'Done' };
  var sc = { todo: 'status-todo', in_progress: 'status-progress', done: 'status-done' };
  document.getElementById('detailStatus').innerHTML = '<span class="status-badge ' + sc[t.status] + '">' + sl[t.status] + '</span>';
  var pc = { low: 'var(--accent-emerald)', medium: 'var(--accent-amber)', high: 'var(--accent-amber)', critical: 'var(--accent-rose)' };
  document.getElementById('detailPriority').innerHTML = '<span style="color:' + pc[t.priority] + ';font-weight:700;text-transform:capitalize">' + (t.priority || 'medium') + '</span>';
  document.getElementById('detailAssignee').textContent = t.assigned_to_name || 'Unassigned';
  var isOverdue = t.due_date && new Date(t.due_date) < new Date() && t.status !== 'done';
  document.getElementById('detailDueDate').innerHTML = t.due_date ? '<span' + (isOverdue ? ' style="color:var(--accent-rose)"' : '') + '>' + t.due_date + '</span>' : 'No due date';
  document.getElementById('detailCreatedBy').textContent = t.created_by_name || 'Unknown';
  document.getElementById('detailUpdated').textContent = formatTimeAbsolute(t.updated_at);
  document.getElementById('detailDescription').textContent = t.description || 'No description provided.';

  // Verification badge
  var vba = document.getElementById('verificationBadgeArea');
  if (t.verification_status) {
    vba.style.display = 'block';
    var vc = { pending_evaluation: 'pending', verified: 'verified', sent_back: 'sent-back' };
    var vl = { pending_evaluation: '\u23F3 Pending Evaluation', verified: '\u2705 Verified by ' + (t.verified_by_name || 'Admin'), sent_back: '\u21A9\uFE0F Sent Back for Revision' };
    vba.innerHTML = '<span class="verification-badge ' + (vc[t.verification_status] || '') + '">' + (vl[t.verification_status] || '') + '</span>' +
      (t.verifier_comments ? '<p style="font-size:0.78rem;color:var(--text-secondary);margin-top:0.5rem;font-style:italic">"' + escapeHtml(t.verifier_comments) + '"</p>' : '');
  } else { vba.style.display = 'none'; }

  // Verification actions
  var va = document.getElementById('verificationActions');
  va.style.display = ((currentUser.role === 'admin' || currentUser.role === 'verifier') && t.verification_status === 'pending_evaluation') ? 'flex' : 'none';
  loadSubtasks(taskId); loadNotes(taskId); loadTaskTimeline(taskId);
}

// Verify / Send Back
document.getElementById('verifyTaskBtn').addEventListener('click', async function() {
  if (!currentDetailTaskId) return;
  try { await api('/tasks/' + currentDetailTaskId + '/verify', { method: 'PUT' }); toast('Task verified!'); loadTasks(); loadDetailPanel(currentDetailTaskId); }
  catch(err) { toast(err.message, 'error'); }
});
document.getElementById('sendBackTaskBtn').addEventListener('click', function() { document.getElementById('sendBackModal').classList.add('active'); });
document.getElementById('cancelSendBack').addEventListener('click', function() { document.getElementById('sendBackModal').classList.remove('active'); });
document.getElementById('sendBackForm').addEventListener('submit', async function(e) {
  e.preventDefault();
  try { await api('/tasks/' + currentDetailTaskId + '/send-back', { method: 'PUT', body: JSON.stringify({ comments: document.getElementById('sendBackComments').value }) }); toast('Task sent back'); document.getElementById('sendBackModal').classList.remove('active'); loadTasks(); loadDetailPanel(currentDetailTaskId); }
  catch(err) { toast(err.message, 'error'); }
});

/* ===== SUBTASKS ===== */
async function loadSubtasks(taskId) {
  try {
    var subs = await api('/tasks/' + taskId + '/subtasks');
    var done = subs.filter(function(s) { return s.completed; }).length;
    document.getElementById('subtaskProgress').textContent = done + '/' + subs.length;
    var bw = document.getElementById('subtaskProgressBarWrapper');
    if (subs.length > 0) { bw.style.display = 'block'; document.getElementById('subtaskProgressFill').style.width = Math.round(done / subs.length * 100) + '%'; } else bw.style.display = 'none';
    var list = document.getElementById('subtaskList');
    list.innerHTML = subs.map(function(s) {
      return '<div class="subtask-item"><label class="subtask-check"><input type="checkbox" ' + (s.completed ? 'checked' : '') + ' data-sid="' + s.id + '" data-tid="' + taskId + '" /><span class="subtask-checkmark"></span></label><span class="subtask-title' + (s.completed ? ' completed' : '') + '">' + escapeHtml(s.title) + '</span><button class="subtask-delete" data-sid="' + s.id + '" data-tid="' + taskId + '"><span class="material-symbols-rounded" style="font-size:0.8rem">close</span></button></div>';
    }).join('');
    list.querySelectorAll('input[type="checkbox"]').forEach(function(cb) { cb.addEventListener('change', async function() { await api('/tasks/' + cb.dataset.tid + '/subtasks/' + cb.dataset.sid, { method: 'PUT', body: JSON.stringify({ completed: cb.checked }) }); loadSubtasks(taskId); }); });
    list.querySelectorAll('.subtask-delete').forEach(function(btn) { btn.addEventListener('click', async function() { await api('/tasks/' + btn.dataset.tid + '/subtasks/' + btn.dataset.sid, { method: 'DELETE' }); loadSubtasks(taskId); }); });
  } catch(e) {}
}
document.getElementById('addSubtaskBtn').addEventListener('click', async function() {
  var input = document.getElementById('subtaskInput');
  if (!input.value.trim() || !currentDetailTaskId) return;
  await api('/tasks/' + currentDetailTaskId + '/subtasks', { method: 'POST', body: JSON.stringify({ title: input.value.trim() }) });
  input.value = ''; loadSubtasks(currentDetailTaskId);
});
document.getElementById('subtaskInput').addEventListener('keydown', function(e) { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('addSubtaskBtn').click(); } });

/* ===== NOTES ===== */
async function loadNotes(taskId) {
  try {
    var notes = await api('/notes?task_id=' + taskId);
    document.getElementById('notesCount').textContent = notes.length;
    var list = document.getElementById('notesList');
    if (notes.length === 0) { list.innerHTML = '<div class="notes-empty">No notes yet</div>'; return; }
    list.innerHTML = notes.map(function(n) {
      var canEdit = n.user_id === currentUser.id || currentUser.role === 'admin';
      return '<div class="note-item"><div class="note-header"><span class="note-author">' + escapeHtml(n.user_name || 'User') + '</span><span class="note-date">' + formatTime(n.created_at) + '</span></div><div class="note-body">' + escapeHtml(n.content) + '</div>' +
        (canEdit ? '<div class="note-actions"><button class="note-edit-btn" data-nid="' + n.id + '">Edit</button><button class="note-delete-btn" data-nid="' + n.id + '">Delete</button></div>' : '') + '</div>';
    }).join('');
    list.querySelectorAll('.note-edit-btn').forEach(function(btn) { btn.addEventListener('click', function() { var note = notes.find(function(n) { return n.id === parseInt(btn.dataset.nid); }); if (note) { document.getElementById('noteEditId').value = note.id; document.getElementById('noteEditContent').value = note.content; noteEditModal.classList.add('active'); } }); });
    list.querySelectorAll('.note-delete-btn').forEach(function(btn) { btn.addEventListener('click', async function() { if (confirm('Delete note?')) { await api('/notes/' + btn.dataset.nid, { method: 'DELETE' }); loadNotes(taskId); } }); });
  } catch(e) {}
}
document.getElementById('addNoteBtn').addEventListener('click', async function() {
  var input = document.getElementById('noteInput');
  if (!input.value.trim() || !currentDetailTaskId) return;
  await api('/notes', { method: 'POST', body: JSON.stringify({ task_id: currentDetailTaskId, content: input.value.trim() }) });
  input.value = ''; loadNotes(currentDetailTaskId);
});
document.getElementById('cancelNoteEditBtn').addEventListener('click', function() { noteEditModal.classList.remove('active'); });
document.getElementById('noteEditForm').addEventListener('submit', async function(e) {
  e.preventDefault();
  await api('/notes/' + document.getElementById('noteEditId').value, { method: 'PUT', body: JSON.stringify({ content: document.getElementById('noteEditContent').value }) });
  noteEditModal.classList.remove('active'); loadNotes(currentDetailTaskId);
});

/* ===== TASK TIMELINE ===== */
async function loadTaskTimeline(taskId) {
  var timeline = document.getElementById('detailTimeline');
  try {
    var logs = await api('/logs?task_id=' + taskId);
    if (logs.length === 0) { timeline.innerHTML = '<div class="notes-empty">No activity yet</div>'; return; }
    timeline.innerHTML = logs.map(function(log, i) {
      var isLast = i === logs.length - 1;
      return '<div class="history-item ' + (isLast ? 'last' : '') + '"><div class="history-connector"><div class="history-dot ' + getLogIconClass(log.action) + '"></div>' + (isLast ? '' : '<div class="history-line"></div>') + '</div><div class="history-content"><div class="history-text">' + getLogEmoji(log.action) + ' ' + escapeHtml(log.details) + '</div><div class="history-meta">' + escapeHtml(log.user_name || 'System') + ' \u00B7 ' + formatTimeAbsolute(log.timestamp) + '</div></div></div>';
    }).join('');
  } catch(e) { timeline.innerHTML = '<div class="notes-empty">Failed to load timeline</div>'; }
}


/* ===== NOTIFICATIONS ===== */
function startNotifPolling(){if(notifPollInterval)clearInterval(notifPollInterval);loadNotifCount();notifPollInterval=setInterval(loadNotifCount,15000)}
async function loadNotifCount(){try{var d=await api('/notifications/unread-count');var b=document.getElementById('notifBadge');if(d.count>0){b.style.display='flex';b.textContent=d.count}else b.style.display='none'}catch(e){}}
document.getElementById('notifBellBtn').addEventListener('click',function(e){e.stopPropagation();document.getElementById('notifDropdown').classList.toggle('open');loadNotifications()});
async function loadNotifications(){try{var n=await api('/notifications?limit=30');var l=document.getElementById('notifList');if(!n.length){l.innerHTML='<div class="notif-empty">No notifications</div>';return}l.innerHTML=n.map(function(x){return'<div class="notif-item '+(x.is_read?'':'unread')+'" data-nid="'+x.id+'"><div class="notif-item-title">'+escapeHtml(x.title)+'</div><div class="notif-item-msg">'+escapeHtml(x.message)+'</div><div class="notif-item-time">'+formatTime(x.created_at)+'</div></div>'}).join('');l.querySelectorAll('.notif-item').forEach(function(i){i.addEventListener('click',async function(){await api('/notifications/'+i.dataset.nid+'/read',{method:'PUT'});i.classList.remove('unread');loadNotifCount()})})}catch(e){}}
document.getElementById('notifMarkAll').addEventListener('click',async function(){await api('/notifications/read-all',{method:'PUT'});loadNotifications();loadNotifCount()});

/* ===== ADMIN DASHBOARD ===== */
async function loadAdminDashboard(){
  if(currentUser.role!=='admin')return;
  try{
    var pb=await api('/boards/pending');document.getElementById('widgetPendingApprovalsVal').textContent=pb.length;
    var pv=await api('/tasks/pending-verification');document.getElementById('widgetPendingVerificationVal').textContent=pv.length;
    var od=await api('/tasks/overdue');document.getElementById('widgetOverdueVal').textContent=od.length;
    var td=new Date().toISOString().split('T')[0];
    var dd;try{dd=await api('/reports/daily?date='+td)}catch(e){dd={summary:{completed_today:0}}}
    document.getElementById('widgetTodayVal').textContent=dd.summary.completed_today;
    var aq=document.getElementById('approvalQueue');
    if(!pb.length)aq.innerHTML='<div class="admin-empty"><span class="material-symbols-rounded">check_circle</span>No pending approvals</div>';
    else aq.innerHTML=pb.map(function(b){var dates=b.planned_start_date&&b.planned_end_date?' \u00B7 '+b.planned_start_date+' \u2192 '+b.planned_end_date:'';return'<div class="approval-card"><div class="approval-info"><h4>'+escapeHtml(b.name)+'</h4><p>'+escapeHtml(b.description||'No description')+'</p><div class="approval-meta">By '+escapeHtml(b.created_by_name||'Unknown')+dates+' \u00B7 '+formatTime(b.created_at)+'</div></div><div class="approval-actions"><button class="btn btn-success btn-sm" onclick="approveBoard('+b.id+')"><span class="material-symbols-rounded" style="font-size:0.9rem">check</span> Approve</button><button class="btn btn-danger btn-sm" onclick="rejectBoard('+b.id+')"><span class="material-symbols-rounded" style="font-size:0.9rem">close</span> Reject</button></div></div>'}).join('');
    var vq=document.getElementById('verificationQueue');
    if(!pv.length)vq.innerHTML='<div class="admin-empty"><span class="material-symbols-rounded">verified</span>No tasks pending verification</div>';
    else vq.innerHTML=pv.map(function(t){return'<div class="verif-card"><div class="verif-info"><h4>'+escapeHtml(t.title)+'</h4><p>'+escapeHtml(t.board_name||'')+' \u00B7 '+escapeHtml(t.assigned_to_name||'Unassigned')+'</p></div><div class="verif-actions"><button class="btn btn-success btn-sm" onclick="quickVerify('+t.id+')"><span class="material-symbols-rounded" style="font-size:0.9rem">verified</span></button><button class="btn btn-warning btn-sm" onclick="quickSendBack('+t.id+')"><span class="material-symbols-rounded" style="font-size:0.9rem">undo</span></button></div></div>'}).join('');
    loadPerformance();loadHighImpact();loadTimeline();loadWorkload();loadAuditLog();populateAdminDropdowns();
  }catch(e){console.error('Admin error:',e)}
}
window.approveBoard=async function(id){try{await api('/boards/'+id+'/approve',{method:'PUT'});toast('Project approved!');loadAdminDashboard();loadBoards()}catch(e){toast(e.message,'error')}};
window.rejectBoard=async function(id){var r=prompt('Rejection reason:');if(r===null)return;try{await api('/boards/'+id+'/reject',{method:'PUT',body:JSON.stringify({reason:r})});toast('Project rejected');loadAdminDashboard()}catch(e){toast(e.message,'error')}};
window.quickVerify=async function(id){try{await api('/tasks/'+id+'/verify',{method:'PUT'});toast('Task verified!');loadAdminDashboard()}catch(e){toast(e.message,'error')}};
window.quickSendBack=async function(id){var c=prompt('Comments:');if(c===null)return;try{await api('/tasks/'+id+'/send-back',{method:'PUT',body:JSON.stringify({comments:c})});toast('Task sent back');loadAdminDashboard()}catch(e){toast(e.message,'error')}};
let selectedPerfUsers = [];
function populateAdminDropdowns(){
  selectedPerfUsers = [];
  updatePerfUserDropdownUI();
  var af=document.getElementById('auditUserFilter');
  af.innerHTML='<option value="">All Users</option>'+users.map(function(u){return'<option value="'+u.id+'">'+escapeHtml(u.display_name)+'</option>'}).join('');
}

function updatePerfUserDropdownUI() {
  var dd = document.getElementById('perfUserSelectDropdown');
  var trigger = document.getElementById('perfUserSelectLabel');
  dd.innerHTML = '<div class="custom-select-option ' + (selectedPerfUsers.length === 0 ? 'selected' : '') + '" onclick="togglePerfUser(null)"><div class="custom-select-checkbox"></div><span class="custom-select-text">All Users</span></div>' + users.map(function(u) {
    var isSelected = selectedPerfUsers.includes(u.id);
    return '<div class="custom-select-option ' + (isSelected ? 'selected' : '') + '" onclick="togglePerfUser(' + u.id + ')"><div class="custom-select-checkbox"></div><div class="custom-select-avatar">' + u.display_name.charAt(0) + '</div><span class="custom-select-text">' + escapeHtml(u.display_name) + '</span></div>';
  }).join('');
  trigger.textContent = selectedPerfUsers.length === 0 ? 'All Users' : selectedPerfUsers.length + ' Users Selected';
}

window.togglePerfUser = function(userId) {
  if (userId === null) { selectedPerfUsers = []; }
  else {
    var idx = selectedPerfUsers.indexOf(userId);
    if (idx > -1) selectedPerfUsers.splice(idx, 1);
    else selectedPerfUsers.push(userId);
  }
  updatePerfUserDropdownUI();
  loadPerformance();
};

document.getElementById('perfUserSelectTrigger').onclick = function(e) {
  e.stopPropagation();
  var dd = document.getElementById('perfUserSelectDropdown');
  var isOpen = dd.classList.contains('open');
  document.querySelectorAll('.custom-select-dropdown').forEach(d => d.classList.remove('open'));
  document.querySelectorAll('.custom-select-trigger').forEach(d => d.classList.remove('active'));
  if (!isOpen) { dd.classList.add('open'); this.classList.add('active'); }
};

/* ===== PERFORMANCE ===== */
function getPerfDateRange(){var a=document.querySelector('.date-preset.active');var r=a?a.dataset.range:'30';if(r==='custom')return{from:document.getElementById('perfFromDate').value,to:document.getElementById('perfToDate').value};var to=new Date(),from=new Date();from.setDate(from.getDate()-parseInt(r));return{from:from.toISOString().split('T')[0],to:to.toISOString().split('T')[0]}}
document.querySelectorAll('.date-preset').forEach(function(btn){btn.addEventListener('click',function(){document.querySelectorAll('.date-preset').forEach(function(b){b.classList.remove('active')});btn.classList.add('active');document.getElementById('customDates').style.display=btn.dataset.range==='custom'?'flex':'none';if(btn.dataset.range!=='custom')loadPerformance()})});

async function loadPerformance(){try{var dr=getPerfDateRange();if(!dr.from||!dr.to)return;var q='from_date='+dr.from+'&to_date='+dr.to;if(selectedPerfUsers.length>0)q+='&user_ids='+selectedPerfUsers.join(',');var d=await api('/performance/summary?'+q);document.getElementById('widgetTeamScoreVal').textContent=d.on_time_rate+'%';var ps=document.getElementById('perfSummary');ps.innerHTML='<div class="perf-stat highlight"><div class="perf-stat-value">'+d.total_completed+'</div><div class="perf-stat-label">Completed</div></div><div class="perf-stat"><div class="perf-stat-value">'+d.avg_completion_days+'d</div><div class="perf-stat-label">Avg Turnaround</div></div><div class="perf-stat"><div class="perf-stat-value">'+d.on_time_rate+'%</div><div class="perf-stat-label">On-Time Rate</div></div><div class="perf-stat"><div class="perf-stat-value">'+d.streak_days+'</div><div class="perf-stat-label">Day Streak</div></div>';if(d.priority_breakdown&&d.priority_breakdown.length&&typeof echarts!=='undefined'){var c=echarts.init(document.getElementById('priorityChart'),'dark');var cl={low:'#10b981',medium:'#f59e0b',high:'#f97316',critical:'#f43f5e'};c.setOption({backgroundColor:'transparent',tooltip:{trigger:'item'},legend:{bottom:10,textStyle:{color:'#9ca3b4'}},series:[{type:'pie',radius:['40%','70%'],itemStyle:{borderRadius:8,borderColor:'#0a0a0e',borderWidth:2},label:{show:false},emphasis:{label:{show:true,fontSize:14,fontWeight:'bold'}},data:d.priority_breakdown.map(function(p){return{value:p.count,name:(p.priority||'none').charAt(0).toUpperCase()+(p.priority||'none').slice(1),itemStyle:{color:cl[p.priority]||'#6366f1'}}})}]});window.addEventListener('resize',function(){c.resize()})}}catch(e){console.error('Perf error:',e)}}

async function loadHighImpact(){try{var dr=getPerfDateRange();var d=await api('/performance/high-impact?from_date='+dr.from+'&to_date='+dr.to+'&limit=10');var l=document.getElementById('highImpactList');if(!d.length){l.innerHTML='<div class="admin-empty"><span class="material-symbols-rounded">star</span>No high-impact completions</div>';return}l.innerHTML=d.map(function(t,i){return'<div class="high-impact-item"><span class="hi-rank">#'+(i+1)+'</span><div class="hi-info"><h4>'+escapeHtml(t.title)+'</h4><p>'+escapeHtml(t.board_name||'')+' \u00B7 '+escapeHtml(t.assigned_to_name||'Unassigned')+' \u00B7 '+(t.time_to_complete_days||0)+' days</p></div><div class="hi-meta"><span>'+getPriorityDot(t.priority)+'</span></div></div>'}).join('')}catch(e){}}

async function loadTimeline() {
  try {
    var d = await api('/performance/timeline');
    var el = document.getElementById('timelineChart');
    if (!d.length || typeof echarts === 'undefined') {
      el.innerHTML = '<div class="admin-empty"><span class="material-symbols-rounded">timeline</span>No timeline data</div>';
      return;
    }

    // ── Safe date parser ──────────────────────────────────────────────────────
    // SQLite timestamps use a space separator ("2026-05-17 10:30:00") which
    // new Date() treats as Invalid Date in Firefox/Safari. Replace with "T".
    function pd(str) {
      if (!str) return null;
      var t = new Date(String(str).replace(' ', 'T'));
      return isNaN(t.getTime()) ? null : t;
    }

    var today = new Date(); today.setHours(23, 59, 59, 0);

    var cats = [], sd = [];
    d.forEach(function(b) {
      var s = pd(b.planned_start_date) || pd(b.actual_start) || pd(b.created_at);
      var e = pd(b.planned_end_date) || pd(b.actual_end) || pd(b.due_date) || today;
      if (!s) return; // skip tasks with no usable start date at all
      // Guard: if start >= end, give the bar at least one day of width
      if (s.getTime() >= e.getTime()) e = new Date(s.getTime() + 86400000);
      cats.push(b.name);
      var sc = { not_started:'#636b80', in_progress:'#f59e0b', completed_on_time:'#10b981',
                 completed_early:'#10b981', completed_late:'#f59e0b', overdue:'#f43f5e' };
      sd.push({ name: b.name, value: [sd.length, s.getTime(), e.getTime(), b.completion_pct || 0],
                itemStyle: { color: sc[b.timeline_status] || '#4b8df8' } });
    });

    if (!sd.length) {
      el.innerHTML = '<div class="admin-empty"><span class="material-symbols-rounded">timeline</span>No timeline data</div>';
      return;
    }

    var allTimes = sd.map(function(b) { return b.value[2]; });
    var maxTs = Math.max.apply(null, allTimes);
    // Pad right edge by 3 days so bars touching today are never clipped
    var xMax = Math.max(maxTs, today.getTime()) + 86400000 * 3;
    var xMin = Math.min.apply(null, sd.map(function(b) { return b.value[1]; })) - 86400000 * 2;

    var chart = echarts.init(el, 'dark');
    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: { formatter: function(p) {
        var v = p.data;
        return '<b>' + v.name + '</b><br/>Progress: ' + v.value[3] + '%<br/>' +
          new Date(v.value[1]).toLocaleDateString() + ' – ' + new Date(v.value[2]).toLocaleDateString();
      }},
      grid: { left: '15%', right: '5%', top: '5%', bottom: '10%' },
      xAxis: { type: 'time', min: xMin, max: xMax,
        axisLabel: { color: '#9ca3b4', fontSize: 11 },
        axisLine:  { lineStyle: { color: 'rgba(255,255,255,0.08)' } },
        splitLine: { show: false }
      },
      yAxis: { type: 'category', data: cats,
        axisLabel: { color: '#9ca3b4', fontSize: 11 },
        axisLine:  { lineStyle: { color: 'rgba(255,255,255,0.08)' } },
        splitLine: { show: false }
      },
      series: [{ type: 'custom',
        renderItem: function(params, api) {
          var idx = api.value(0);
          var st  = api.coord([api.value(1), idx]);
          var en  = api.coord([api.value(2), idx]);
          var h   = api.size([0, 1])[1] * 0.55;
          var w   = Math.max(en[0] - st[0], 6);
          var pct = (api.value(3) || 0) / 100;
          return { type: 'group', children: [
            // Background bar
            { type: 'rect', shape: { x: st[0], y: st[1]-h/2, width: w, height: h, r: 4 },
              style: Object.assign({}, api.style(), { opacity: 0.85 }) },
            // Progress overlay (white tint up to completion %)
            { type: 'rect', shape: { x: st[0], y: st[1]-h/2, width: w * pct, height: h, r: [4,0,0,4] },
              style: { fill: 'rgba(255,255,255,0.18)' } }
          ]};
        },
        data: sd, encode: { x: [1, 2], y: 0 }
      }]
    });

    // ── Month / Week zoom toggle ──────────────────────────────────────────────
    document.querySelectorAll('.timeline-zoom-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        document.querySelectorAll('.timeline-zoom-btn').forEach(function(b) { b.classList.remove('active'); });
        btn.classList.add('active');
        var now = new Date();
        var start = btn.dataset.zoom === 'week'
          ? new Date(now.getTime() - 86400000 * 7)
          : new Date(now.getTime() - 86400000 * 30);
        chart.setOption({ xAxis: { min: start.getTime(), max: new Date(now.getTime() + 86400000 * 2).getTime() } });
      });
    });

    window.addEventListener('resize', function() { chart.resize(); });
  } catch(e) { console.error('Timeline error:', e); }
}

async function loadWorkload(){try{if(typeof echarts==='undefined')return;var allTasks=await api('/tasks?all_boards=1');var wl={};users.forEach(function(u){wl[u.id]={name:u.display_name,todo:0,in_progress:0,done:0}});allTasks.forEach(function(t){if(t.assigned_to&&wl[t.assigned_to]){wl[t.assigned_to][t.status]=(wl[t.assigned_to][t.status]||0)+1}});var data=Object.values(wl).filter(function(u){return u.todo+u.in_progress+u.done>0});if(!data.length){document.getElementById('workloadChart').innerHTML='<div class="admin-empty"><span class="material-symbols-rounded">group_work</span>No workload data</div>';return}var c=echarts.init(document.getElementById('workloadChart'),'dark');c.setOption({backgroundColor:'transparent',tooltip:{trigger:'axis',axisPointer:{type:'shadow'}},legend:{data:['To Do','In Progress','Done'],bottom:5,textStyle:{color:'#9ca3b4'}},grid:{left:'10%',right:'5%',top:'5%',bottom:'20%'},xAxis:{type:'category',data:data.map(function(d){return d.name}),axisLabel:{color:'#9ca3b4',fontSize:11}},yAxis:{type:'value',axisLabel:{color:'#636b80'},splitLine:{lineStyle:{color:'rgba(255,255,255,0.05)'}}},series:[{name:'To Do',type:'bar',stack:'total',data:data.map(function(d){return d.todo}),itemStyle:{color:'#6366f1',borderRadius:[0,0,0,0]}},{name:'In Progress',type:'bar',stack:'total',data:data.map(function(d){return d.in_progress}),itemStyle:{color:'#f59e0b'}},{name:'Done',type:'bar',stack:'total',data:data.map(function(d){return d.done}),itemStyle:{color:'#10b981',borderRadius:[4,4,0,0]}}]});window.addEventListener('resize',function(){c.resize()})}catch(e){console.error('Workload error:',e)}}

async function loadAuditLog(){try{var t=document.getElementById('auditTypeFilter').value;var u=document.getElementById('auditUserFilter').value;var q='?limit=50';if(t)q+='&event_type='+t;if(u)q+='&user_id='+u;var logs=await api('/audit'+q);var l=document.getElementById('auditLogList');if(!logs.length){l.innerHTML='<div class="admin-empty"><span class="material-symbols-rounded">shield</span>No audit events</div>';return}var ic={board_created:'\u2728',board_approved:'\u2705',board_rejected:'\u274C',task_verified:'\u2611\uFE0F',task_sent_back:'\u21A9\uFE0F'};l.innerHTML=logs.map(function(x){return'<div class="audit-item"><div class="audit-icon">'+(ic[x.event_type]||'\uD83D\uDCCB')+'</div><div class="audit-content"><p>'+escapeHtml(x.details)+'</p><div class="audit-meta">'+escapeHtml(x.actor_name||'System')+' \u00B7 '+formatTimeAbsolute(x.timestamp)+'</div></div></div>'}).join('')}catch(e){}}
document.getElementById('auditTypeFilter').addEventListener('change',loadAuditLog);
document.getElementById('auditUserFilter').addEventListener('change',loadAuditLog);

/* ===== LOGS ===== */
var lastLogsHtml='';
async function loadLogs(silent){try{var logs=await api('/logs?board_id='+currentBoardId);var c=document.getElementById('logsList');if(!logs.length){var h='<div class="column-empty"><span class="material-symbols-rounded empty-icon">inbox</span><p>No activity logs yet</p></div>';if(silent&&h===lastLogsHtml)return;lastLogsHtml=h;c.innerHTML=h;return}var html=logs.map(function(l){return'<div class="log-entry"><div class="log-icon '+getLogIconClass(l.action)+'">'+getLogEmoji(l.action)+'</div><div class="log-content"><div class="log-text">'+escapeHtml(l.details)+'</div><div class="log-meta">'+escapeHtml(l.user_name||'System')+' \u00B7 '+formatTime(l.timestamp)+'</div></div></div>'}).join('');if(silent&&html===lastLogsHtml)return;lastLogsHtml=html;c.innerHTML=html}catch(e){if(!silent)throw e}}
function getLogIconClass(a){if(a.includes('created'))return'created';if(a.includes('status'))return'status';if(a.includes('deleted'))return'deleted';if(a.includes('report'))return'report';if(a.includes('note'))return'note';return'updated'}
function getLogEmoji(a){if(a.includes('created'))return'\u2728';if(a.includes('status'))return'\uD83D\uDD04';if(a.includes('deleted'))return'\uD83D\uDDD1\uFE0F';if(a.includes('report'))return'\uD83D\uDCCA';if(a.includes('note'))return'\uD83D\uDCDD';if(a.includes('verif'))return'\u2705';return'\u270F\uFE0F'}

/* ===== REPORTS ===== */
var lastReportsHtml='';
async function loadReports(silent){try{var r=await api('/reports?board_id='+currentBoardId);var l=document.getElementById('reportsList');if(!r.length){var h='<p style="color:var(--text-muted);font-size:0.82rem;padding:0.5rem">No reports yet</p>';if(silent&&h===lastReportsHtml)return;lastReportsHtml=h;l.innerHTML=h;return}var html=r.map(function(x){return'<div class="report-item" onclick="viewReport(\''+x.filename+'\')"><div class="report-name"><span class="material-symbols-rounded" style="font-size:1rem">description</span> '+x.date+'</div><div class="report-date">'+new Date(x.created).toLocaleString()+'</div></div>'}).join('');if(silent&&html===lastReportsHtml)return;lastReportsHtml=html;l.innerHTML=html}catch(e){if(!silent)throw e}}
window.viewReport=async function(f){document.querySelectorAll('.report-item').forEach(function(e){e.classList.remove('active')});if(event)event.currentTarget.classList.add('active');try{var d=await api('/reports/'+f+'?board_id='+currentBoardId);document.getElementById('reportContent').innerHTML=marked.parse(d.content);window.currentViewingReportMarkdown=d.content;window.currentViewingReportTitle=f.replace('.md','');var db=document.getElementById('downloadPdfBtn');if(db)db.style.display='inline-flex'}catch(e){toast(e.message,'error')}};
document.getElementById('generateReportBtn').addEventListener('click',async function(){var b=this;if(b.disabled)return;b.disabled=true;b.innerHTML='<span class="material-symbols-rounded" style="font-size:1rem">hourglass_top</span> Generating...';try{var r=await api('/reports/generate',{method:'POST',body:JSON.stringify({board_id:currentBoardId})});if(r.skipped)toast('Report up-to-date','info');else toast('Report generated');await loadReports()}catch(e){toast(e.message,'error')}finally{b.disabled=false;b.innerHTML='<span class="material-symbols-rounded" style="font-size:1rem">bolt</span> Generate AI Report'}});

/* ===== DAILY REPORT ===== */
async function loadDailyReport(){try{var d=await api('/reports/daily?board_id='+currentBoardId);var h=document.getElementById('dailyReportHeader');h.innerHTML='<div class="dr-stat"><div class="dr-stat-value">'+d.summary.completed_today+'</div><div class="dr-stat-label">Completed Today</div></div><div class="dr-stat"><div class="dr-stat-value">'+d.summary.total_in_progress+'</div><div class="dr-stat-label">In Progress</div></div><div class="dr-stat"><div class="dr-stat-value"'+(d.summary.total_overdue>0?' style="color:var(--accent-rose)"':'')+'>'+d.summary.total_overdue+'</div><div class="dr-stat-label">Overdue</div></div><div class="dr-stat"><div class="dr-stat-value">'+d.summary.completion_rate+'%</div><div class="dr-stat-label">Completion Rate</div></div>';var s=d.sections,html='';if(s.completed.length)html+='<div class="dr-section"><div class="dr-section-title"><span class="material-symbols-rounded">check_circle</span> Completed</div>'+s.completed.map(function(t){return drTask(t)}).join('')+'</div>';if(s.in_progress.length)html+='<div class="dr-section"><div class="dr-section-title"><span class="material-symbols-rounded">pending</span> In Progress</div>'+s.in_progress.map(function(t){return drTask(t)}).join('')+'</div>';if(s.overdue.length)html+='<div class="dr-section"><div class="dr-section-title" style="color:var(--accent-rose)"><span class="material-symbols-rounded">warning</span> Overdue</div>'+s.overdue.map(function(t){return drTask(t)}).join('')+'</div>';if(s.upcoming.length)html+='<div class="dr-section"><div class="dr-section-title"><span class="material-symbols-rounded">upcoming</span> Due Tomorrow</div>'+s.upcoming.map(function(t){return drTask(t)}).join('')+'</div>';document.getElementById('dailyReportSections').innerHTML=html||'<div class="admin-empty"><span class="material-symbols-rounded">analytics</span>No report data for today</div>'}catch(e){}}
function drTask(t){return'<div class="dr-task-item"><span>'+getPriorityDot(t.priority)+'</span><span class="dr-task-name">'+escapeHtml(t.title)+'</span><div class="dr-task-meta"><span style="color:var(--text-secondary)">'+escapeHtml(t.assigned_to_name||'Unassigned')+'</span>'+(t.due_date?'<span style="color:var(--text-muted)">'+t.due_date+'</span>':'')+'</div></div>'}

/* ===== EXPORT ===== */
document.getElementById('exportCsvBtn').addEventListener('click',async function(){try{var d=await api('/reports/daily?board_id='+currentBoardId);var all=[].concat(d.sections.completed,d.sections.in_progress,d.sections.overdue,d.sections.upcoming);var csv='Title,Status,Priority,Assignee,Due Date\n';all.forEach(function(t){csv+='"'+(t.title||'').replace(/"/g,'""')+'","'+t.status+'","'+t.priority+'","'+(t.assigned_to_name||'')+'","'+(t.due_date||'')+'"\n'});var blob=new Blob([csv],{type:'text/csv'});var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='report_'+new Date().toISOString().split('T')[0]+'.csv';a.click();toast('CSV exported')}catch(e){toast(e.message,'error')}});
document.getElementById('exportPdfBtn').addEventListener('click',function(){window.print()});

/* ===== GLOBAL SEARCH ===== */
document.getElementById('globalSearchBtn').addEventListener('click',function(){document.getElementById('globalSearchModal').classList.add('active');setTimeout(function(){document.getElementById('globalSearchInput').focus()},100)});
var gsDb=null;
document.getElementById('globalSearchInput').addEventListener('input',function(){clearTimeout(gsDb);gsDb=setTimeout(async function(){var q=document.getElementById('globalSearchInput').value.trim();var r=document.getElementById('globalSearchResults');if(!q){r.innerHTML='';return}try{var t=await api('/tasks?search='+encodeURIComponent(q));if(!t.length){r.innerHTML='<div class="admin-empty">No results</div>';return}r.innerHTML=t.slice(0,15).map(function(x){return'<div class="search-result-item" data-tid="'+x.id+'" data-bid="'+x.board_id+'"><h4>'+escapeHtml(x.title)+'</h4><p>'+escapeHtml(x.board_name||'Board')+' \u00B7 '+escapeHtml(x.assigned_to_name||'Unassigned')+' \u00B7 '+formatStatus(x.status)+'</p></div>'}).join('');r.querySelectorAll('.search-result-item').forEach(function(i){i.addEventListener('click',async function(){document.getElementById('globalSearchModal').classList.remove('active');var bid=parseInt(i.dataset.bid),tid=parseInt(i.dataset.tid);if(bid!==currentBoardId)await switchBoard(bid);navButtons.forEach(function(b){b.classList.remove('active')});document.getElementById('navBoard').classList.add('active');Object.values(views).forEach(function(v){document.getElementById(v).classList.remove('active')});document.getElementById('boardView').classList.add('active');currentView='board';setTimeout(function(){openDetailPanel(tid)},300)})})}catch(e){}},300)});

/* ===== UTILITIES ===== */
function escapeHtml(t){if(!t)return'';var d=document.createElement('div');d.textContent=t;return d.innerHTML}
function formatTime(ts){if(!ts)return'';var d=new Date(ts.replace(' ','T'));var diff=Date.now()-d.getTime();if(diff<60000)return'just now';if(diff<3600000)return Math.floor(diff/60000)+'m ago';if(diff<86400000)return Math.floor(diff/3600000)+'h ago';return d.toLocaleDateString('en-US',{month:'short',day:'numeric'})}
function formatTimeAbsolute(ts){if(!ts)return'';var d=new Date(ts.replace(' ','T'));return d.toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',hour12:true})}
function formatStatus(s){return{todo:'To Do',in_progress:'In Progress',done:'Done'}[s]||s}
function formatDueDate(ds){if(!ds)return'';var d=new Date(ds+'T00:00:00');var now=new Date();now.setHours(0,0,0,0);var diff=Math.round((d-now)/86400000);if(diff===0)return'Today';if(diff===1)return'Tomorrow';if(diff===-1)return'Yesterday';if(diff>0&&diff<=7)return'in '+diff+' days';if(diff<0)return Math.abs(diff)+' days ago';return d.toLocaleDateString('en-US',{month:'short',day:'numeric'})}

/* ===== KEYBOARD ===== */
document.addEventListener('keydown',function(e){if(e.key==='Escape'){if(document.getElementById('sendBackModal').classList.contains('active'))document.getElementById('sendBackModal').classList.remove('active');else if(document.getElementById('globalSearchModal').classList.contains('active'))document.getElementById('globalSearchModal').classList.remove('active');else if(noteEditModal.classList.contains('active'))noteEditModal.classList.remove('active');else if(taskModal.classList.contains('active'))closeModal();else if(boardModal.classList.contains('active'))closeBoardModal();else if(detailPanel.classList.contains('open'))closeDetailPanel()}if(e.key==='n'&&!e.ctrlKey&&!e.metaKey&&!e.target.matches('input,textarea,select')){e.preventDefault();openModal()}if(e.key==='/'&&!e.target.matches('input,textarea,select')){e.preventDefault();document.getElementById('globalSearchBtn').click()}});

/* ===== PDF REPORT EXPORT ===== */
window.currentViewingReportMarkdown = "";
window.currentViewingReportTitle = "";

window.generateTTDIPDF = function(markdown, title) {
  document.getElementById('pdfDate').textContent = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' });
  document.getElementById('pdfProject').textContent = title || "Performance Report";

  // ── Strip emojis ──────────────────────────────────────────────────────────
  // Emojis render as blurry OS-level images (effectively GIFs) in html2canvas
  // because they are rasterised by the OS font stack, not the browser text
  // renderer. Removing them before parsing keeps the PDF clean and professional.
  var cleanMarkdown = markdown
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '') // surrogate pairs  (🔥📊✅ etc.)
    .replace(/[\u2600-\u27BF]/g, '')                 // misc symbols & dingbats (☑ ★ ✓)
    .replace(/[\u2300-\u23FF]/g, '')                 // technical / clock symbols
    .replace(/[\uFE00-\uFE0F]/g, '')                 // variation selectors
    .replace(/\u200D/g, '')                          // zero-width joiners
    .replace(/\uFE0F/g, '')                          // emoji presentation selectors
    .replace(/^\s*#+\s*$/gm, '')                     // lone heading lines left after emoji removal
    .replace(/\n{3,}/g, '\n\n')                      // collapse excess blank lines
    .trim();

  document.getElementById('pdfTemplateContent').innerHTML = marked.parse(cleanMarkdown);

  var element = document.getElementById('pdfTemplate');
  var wrapper  = document.getElementById('pdfWrapper');

  // ── Capture positioning fix ───────────────────────────────────────────────
  // ROOT CAUSE: html2canvas RESPECTS `visibility:hidden` — it renders the
  // element as fully transparent, producing a blank white left column.
  // Additionally, `left:-9999px` places the element entirely outside the
  // viewport x-range [0, viewportWidth], so html2canvas clips it to nothing.
  //
  // FIX: Place the wrapper at (0,0) so it sits inside the viewport horizontally,
  // and use `opacity:0` (NOT visibility:hidden) — opacity is a compositing
  // property that html2canvas does NOT apply during canvas painting, so the
  // element renders at full opacity in the captured canvas while being
  // completely invisible to the user.
  var prev = {
    position:  wrapper.style.position,
    left:      wrapper.style.left,
    top:       wrapper.style.top,
    zIndex:    wrapper.style.zIndex,
    opacity:   wrapper.style.opacity,
    pointerEvents: wrapper.style.pointerEvents
  };
  wrapper.style.position     = 'fixed';
  wrapper.style.left         = '0px';      // inside viewport — html2canvas can see it
  wrapper.style.top          = '0px';
  wrapper.style.zIndex       = '99999';
  wrapper.style.opacity      = '0';        // invisible to user, fully rendered by html2canvas
  wrapper.style.pointerEvents = 'none';    // prevent accidental interaction during capture

  function restoreWrapper() {
    wrapper.style.position     = prev.position;
    wrapper.style.left         = prev.left;
    wrapper.style.top          = prev.top;
    wrapper.style.zIndex       = prev.zIndex;
    wrapper.style.opacity      = prev.opacity;
    wrapper.style.pointerEvents = prev.pointerEvents;
  }

  // Two frames: first for style application, second for layout recalculation
  requestAnimationFrame(function() {
    requestAnimationFrame(function() {
    var filename = (title || 'report').replace(/[^a-z0-9]/gi, '_').toLowerCase() + '.pdf';
    var opt = {
      margin:      [10, 0, 10, 0],
      filename:    filename,
      image:       { type: 'jpeg', quality: 0.98 },
      html2canvas: {
        scale:       2,
        useCORS:     true,
        logging:     false,
        scrollX:     0,
        scrollY:     0,
        windowWidth: 794
      },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
    };

    toast('Generating PDF...', 'info');
    html2pdf()
      .set(opt)
      .from(element)
      .save()
      .then(function() {
        restoreWrapper();
        toast('PDF downloaded successfully', 'success');
      })
      .catch(function(err) {
        restoreWrapper();
        console.error('PDF generation error:', err);
        toast('PDF generation failed — check console for details', 'error');
      });
    });
  });
};

var perfBtn = document.getElementById('generatePerfReportBtn');
if(perfBtn) {
  perfBtn.addEventListener('click', async function() {
    var b = this; if (b.disabled) return; b.disabled = true;
    var originalHtml = b.innerHTML;
    b.innerHTML = '<span class="material-symbols-rounded" style="font-size:1rem">hourglass_top</span> Generating AI Report...';
    try {
      var dr = getPerfDateRange();
      var body = { from_date: dr.from, to_date: dr.to, user_ids: selectedPerfUsers.join(',') };
      var res = await api('/performance/generate-report', { method: 'POST', body: JSON.stringify(body) });
      generateTTDIPDF(res.markdown, 'Performance_Report_' + dr.from + '_to_' + dr.to);
    } catch(e) {
      toast(e.message, 'error');
    } finally {
      b.disabled = false;
      b.innerHTML = originalHtml;
    }
  });
}

var dlPdfBtn = document.getElementById('downloadPdfBtn');
if(dlPdfBtn) {
  dlPdfBtn.addEventListener('click', function() {
    if (window.currentViewingReportMarkdown) {
      generateTTDIPDF(window.currentViewingReportMarkdown, window.currentViewingReportTitle);
    }
  });
}

/* ===== INIT ===== */
checkSession();
