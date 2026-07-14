// ProjectFlow - Performance Analysis Platform
let token = localStorage.getItem('pf_token');
let currentUser = null, users = [], currentBoardMembers = [], tasks = [], boards = [];
let currentBoardId = parseInt(localStorage.getItem('pf_board_id')) || 1;
let currentView = 'projects', pollInterval = null, lastTasksHash = '';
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
  populateLogUserFilter();
  await loadBoards(); await loadBoardRole(); await loadTasks(); await loadStats();
  if (currentView === 'projects') await loadProjectsDashboard();
  updateGitTabVisibility();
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
    var sb = '';
    if (b.status === 'pending_approval') {
      sb = '<span class="board-status-badge board-status-pending">Pending</span>';
    } else if (b.type === 'personal') {
      sb = '<span class="board-status-badge board-status-personal">Personal</span>';
    }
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
  updateGitTabVisibility();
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
var views = { projects: 'projectsView', board: 'boardView', calendar: 'calendarView', logs: 'logsView', reports: 'reportsView', git: 'gitView', admin: 'adminView', projectDetail: 'projectDetailView' };

window.showView = function(view, extraParam) {
  if (view === currentView && !extraParam) return;
  
  var currentActiveEl = document.getElementById(views[currentView]);
  
  navButtons.forEach(function(b) {
    if (b.dataset.view === view) b.classList.add('active');
    else b.classList.remove('active');
  });
  
  function triggerLoad() {
    if (view === 'projects') loadProjectsDashboard();
    if (view === 'board') loadTasks();
    if (view === 'calendar') loadCalendar();
    if (view === 'logs') loadLogs();
    if (view === 'reports') { loadReports(); loadDailyReport(); }
    if (view === 'git') loadGitDashboard();
    if (view === 'admin') loadAdminDashboard();
    if (view === 'projectDetail') loadProjectDetail(extraParam);
  }
  
  if (currentActiveEl) {
    currentActiveEl.classList.add('view-exiting');
    setTimeout(function() {
      currentActiveEl.classList.remove('active', 'view-exiting');
      var newEl = document.getElementById(views[view]);
      if (newEl) newEl.classList.add('active');
      triggerLoad();
    }, 240);
  } else {
    var newEl = document.getElementById(views[view]);
    if (newEl) newEl.classList.add('active');
    triggerLoad();
  }
  
  currentView = view;
};

navButtons.forEach(function(btn) {
  btn.addEventListener('click', function() {
    showView(btn.dataset.view);
  });
});

/* ===== DROPDOWNS ===== */
function populateAssigneeDropdown() {
  var sel = document.getElementById('taskAssigneeInput');
  if (sel) {
    sel.innerHTML = '<option value="">Unassigned</option>' + currentBoardMembers.map(function(u) { return '<option value="' + u.user_id + '">' + escapeHtml(u.display_name) + '</option>'; }).join('');
  }
  var sel2 = document.getElementById('taskSecondaryAssigneeInput');
  if (sel2) {
    sel2.innerHTML = '<option value="">None</option>' + currentBoardMembers.map(function(u) { return '<option value="' + u.user_id + '">' + escapeHtml(u.display_name) + '</option>'; }).join('');
  }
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
  if (t.verification_status === 'verified') vb = '<span class="verification-badge verified" style="font-size:0.65rem;padding:0.1rem 0.4rem">✓ Verified</span>';
  else if (t.verification_status === 'pending_evaluation') vb = '<span class="verification-badge pending" style="font-size:0.65rem;padding:0.1rem 0.4rem">⏳ Pending</span>';
  else if (t.verification_status === 'sent_back') vb = '<span class="verification-badge sent-back" style="font-size:0.65rem;padding:0.1rem 0.4rem">↩ Revision</span>';
  var si = t.subtask_count > 0 ? '<span style="font-size:0.72rem;color:var(--text-muted)">☑ ' + t.subtask_done + '/' + t.subtask_count + '</span>' : '';
  
  var assignee = t.assigned_to_name
    ? '<span class="task-card-assignee" title="Primary Assignee: ' + escapeHtml(t.assigned_to_name) + '"><span class="mini-avatar">' + t.assigned_to_name.charAt(0) + '</span>' + escapeHtml(t.assigned_to_name) + '</span>'
    : '<span style="font-size:0.78rem;color:var(--text-muted)">Unassigned</span>';
    
  var secondary = t.secondary_assignee_name
    ? '<span class="task-card-assignee secondary" title="Secondary Assignee: ' + escapeHtml(t.secondary_assignee_name) + '" style="opacity: 0.85; border-style: dashed; border-color: var(--border-medium);"><span class="mini-avatar" style="background: rgba(var(--accent-indigo-rgb), 0.15); border: 1px dashed var(--accent-indigo); color: var(--accent-indigo);">' + t.secondary_assignee_name.charAt(0) + '</span>' + escapeHtml(t.secondary_assignee_name) + '</span>'
    : '';

  return '<div class="task-card priority-' + (t.priority || 'medium') + '" draggable="true" data-id="' + t.id + '" data-status="' + t.status + '">' +
    '<div class="task-card-actions"><button class="edit-btn" title="Edit"><span class="material-symbols-rounded" style="font-size:0.85rem">edit</span></button><button class="delete-btn" title="Delete"><span class="material-symbols-rounded" style="font-size:0.85rem">delete</span></button></div>' +
    '<div class="task-card-title">' + dot + ' ' + escapeHtml(t.title) + '</div>' +
    (t.description ? '<div class="task-card-desc">' + escapeHtml(t.description) + '</div>' : '') +
    '<div class="task-card-meta"><div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap">' + assignee + secondary + si + vb + '</div>' +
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
      var res = await api('/tasks/' + taskId, { method: 'PUT', body: JSON.stringify({ status: status }) }); 
      await loadTasks(); 
      loadStats(); 
      if (status === 'in_progress' && res && res.git_branch) {
        showBranchInstructionsModal(res.title, res.git_branch);
      }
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
      if (currentBoardRole.canAssign) {
        document.getElementById('taskAssigneeInput').value = t.assigned_to || '';
        document.getElementById('taskSecondaryAssigneeInput').value = t.secondary_assignee || '';
      }
      document.getElementById('taskDueDateInput').value = t.due_date || '';
    }
  } else {
    document.getElementById('taskAssigneeInput').value = '';
    document.getElementById('taskSecondaryAssigneeInput').value = '';
  }
  taskModal.classList.add('active');
  document.getElementById('taskTitleInput').focus();
}
function closeModal() { taskModal.classList.remove('active'); }

document.getElementById('taskForm').addEventListener('submit', async function(e) {
  e.preventDefault();
  var id = document.getElementById('taskId').value;
  var body = { 
    title: document.getElementById('taskTitleInput').value.trim(), 
    description: document.getElementById('taskDescInput').value, 
    status: document.getElementById('taskStatusInput').value, 
    priority: document.getElementById('taskPriorityInput').value, 
    assigned_to: document.getElementById('taskAssigneeInput').value || null, 
    secondary_assignee: document.getElementById('taskSecondaryAssigneeInput').value || null,
    due_date: document.getElementById('taskDueDateInput').value || null, 
    board_id: currentBoardId 
  };
  try {
    if (id) { 
      var res = await api('/tasks/' + id, { method: 'PUT', body: JSON.stringify(body) }); 
      toast('Task updated'); 
      if (body.status === 'in_progress' && res && res.git_branch) {
        showBranchInstructionsModal(res.title, res.git_branch);
      }
    } else { 
      await api('/tasks', { method: 'POST', body: JSON.stringify(body) }); 
      toast('Task created'); 
    }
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
  
  var gitSec = document.querySelector('.git-settings-section');
  var boardTypeSelect = document.getElementById('boardTypeSelect');
  
  function toggleGitSettingsDisplay() {
    if (gitSec && boardTypeSelect) {
      var isOfficial = boardTypeSelect.value === 'official';
      var isAdmin = currentUser && currentUser.role === 'admin';
      gitSec.style.display = (isOfficial && isAdmin) ? 'block' : 'none';
    }
  }

  boardTypeSelect.onchange = toggleGitSettingsDisplay;

  // Populate secondary owners select list
  var secOwnerSelect = document.getElementById('boardSecondaryOwnerSelect');
  if (secOwnerSelect) {
    secOwnerSelect.innerHTML = '<option value="">None</option>' + users.map(function(u) {
      return '<option value="' + u.id + '">' + escapeHtml(u.display_name) + '</option>';
    }).join('');
  }

  if (editId) {
    var b = boards.find(function(x) { return x.id === editId; });
    if (b) {
      document.getElementById('boardNameInput').value = b.name;
      document.getElementById('boardDescInput').value = b.description || '';
      boardTypeSelect.value = b.type || 'official';
      document.getElementById('boardReportTimeInput').value = b.report_time || '23:30';
      document.getElementById('boardAiToggle').checked = !!b.ai_reports_enabled;
      document.getElementById('boardStartDate').value = b.planned_start_date || '';
      document.getElementById('boardEndDate').value = b.planned_end_date || '';
      document.getElementById('boardGitUrl').value = b.git_server_url || '';
      document.getElementById('boardRepoPath').value = b.repo_path || '';
      document.getElementById('boardProductionServerUrl').value = b.production_server_url || '';
      document.getElementById('boardProductionRepoPath').value = b.production_repo_path || '';
      document.getElementById('boardDivisionSelect').value = b.division || '';
      document.getElementById('boardExtendedEndDate').value = b.extended_end_date || '';
      document.getElementById('boardDelayReasonSelect').value = b.delay_reason || '';
      document.getElementById('boardSecondaryOwnerSelect').value = b.secondary_owner_id || '';
    }
  } else {
    boardTypeSelect.value = 'official';
    document.getElementById('boardDivisionSelect').value = '';
    document.getElementById('boardExtendedEndDate').value = '';
    document.getElementById('boardDelayReasonSelect').value = '';
    document.getElementById('boardSecondaryOwnerSelect').value = '';
    document.getElementById('boardProductionServerUrl').value = '';
    document.getElementById('boardProductionRepoPath').value = '';
  }
  
  toggleGitSettingsDisplay();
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
  var body = { 
    name: document.getElementById('boardNameInput').value.trim(), 
    description: document.getElementById('boardDescInput').value, 
    report_time: document.getElementById('boardReportTimeInput').value, 
    ai_reports_enabled: document.getElementById('boardAiToggle').checked, 
    members: members, 
    planned_start_date: document.getElementById('boardStartDate').value || null, 
    planned_end_date: document.getElementById('boardEndDate').value || null, 
    git_server_url: document.getElementById('boardGitUrl').value.trim() || null, 
    repo_path: document.getElementById('boardRepoPath').value.trim() || null,
    production_server_url: document.getElementById('boardProductionServerUrl').value.trim() || null,
    production_repo_path: document.getElementById('boardProductionRepoPath').value.trim() || null,
    division: document.getElementById('boardDivisionSelect').value || null,
    extended_end_date: document.getElementById('boardExtendedEndDate').value || null,
    delay_reason: document.getElementById('boardDelayReasonSelect').value || null,
    secondary_owner_id: document.getElementById('boardSecondaryOwnerSelect').value ? parseInt(document.getElementById('boardSecondaryOwnerSelect').value) : null,
    type: document.getElementById('boardTypeSelect').value
  };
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
  var primary = t.assigned_to_name || 'Unassigned';
  var secondary = t.secondary_assignee_name ? ' | Secondary: ' + t.secondary_assignee_name : '';
  document.getElementById('detailAssignee').textContent = primary + secondary;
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

  // Git branch info
  var gba = document.getElementById('gitBranchArea');
  var retryBtn = document.getElementById('retryGitBranchBtn');
  if (t.git_branch || t.git_branch_status) {
    gba.style.display = 'block';
    document.getElementById('detailGitBranch').textContent = t.git_branch || 'No branch';
    var sb = document.getElementById('gitBranchStatusBadge');
    if (t.git_branch_status === 'created') {
      sb.className = 'git-branch-status-badge status-created';
      sb.textContent = '\u2713 Branch created successfully';
      retryBtn.style.display = 'none';
    } else if (t.git_branch_status === 'failed') {
      sb.className = 'git-branch-status-badge status-failed';
      sb.textContent = '\u2717 Branch creation failed';
      retryBtn.style.display = 'inline-flex';
      var errEl = document.getElementById('gitBranchError');
      if (t.git_branch_error) { errEl.style.display = 'block'; errEl.textContent = t.git_branch_error; }
      else errEl.style.display = 'none';
    } else {
      sb.className = 'git-branch-status-badge';
      sb.textContent = '';
      retryBtn.style.display = 'none';
    }
  } else {
    gba.style.display = 'none';
  }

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
window.copyNoteText = function(btn, noteId) {
  if (!window.currentDetailNotes) return;
  var note = window.currentDetailNotes.find(function(n) { return n.id === noteId; });
  if (!note) return;
  navigator.clipboard.writeText(note.content).then(function() {
    var icon = btn.querySelector('.material-symbols-rounded');
    var txt = btn.querySelector('span:not(.material-symbols-rounded)');
    if (icon) icon.textContent = 'check';
    if (txt) txt.textContent = 'Copied!';
    btn.classList.add('copied');
    setTimeout(function() {
      if (icon) icon.textContent = 'content_copy';
      if (txt) txt.textContent = 'Copy';
      btn.classList.remove('copied');
    }, 2000);
  }).catch(function() {});
};

async function loadNotes(taskId) {
  try {
    var notes = await api('/notes?task_id=' + taskId);
    window.currentDetailNotes = notes;
    document.getElementById('notesCount').textContent = notes.length;
    var list = document.getElementById('notesList');
    if (notes.length === 0) { list.innerHTML = '<div class="notes-empty">No notes yet</div>'; return; }
    list.innerHTML = notes.map(function(n) {
      var canEdit = n.user_id === currentUser.id || currentUser.role === 'admin';
      var lines = n.content.split('\n');
      var isLong = lines.length > 5 || n.content.length > 300;
      var bodyClass = 'note-body' + (isLong ? ' collapsible collapsed' : '');
      var initial = (n.user_name || 'U').charAt(0).toUpperCase();
      
      return '<div class="note-item">' +
        '<div class="note-header">' +
          '<div class="note-author">' +
            '<div class="note-avatar">' + initial + '</div>' +
            '<span class="note-author-name">' + escapeHtml(n.user_name || 'User') + '</span>' +
          '</div>' +
          '<div style="display:flex; align-items:center; gap:0.6rem;">' +
            '<span class="note-time">' + formatTime(n.created_at) + '</span>' +
            '<button class="note-copy-btn" onclick="copyNoteText(this, ' + n.id + ')" title="Copy Note">' +
              '<span class="material-symbols-rounded" style="font-size:0.85rem">content_copy</span>' +
              '<span>Copy</span>' +
            '</button>' +
          '</div>' +
        '</div>' +
        '<div class="' + bodyClass + '" onclick="if(this.classList.contains(\'collapsible\')) this.classList.toggle(\'collapsed\')">' + escapeHtml(n.content) + '</div>' +
        (canEdit ? '<div class="note-actions" style="margin-top:0.45rem;"><button class="note-edit-btn note-action-btn" data-nid="' + n.id + '" title="Edit Note"><span class="material-symbols-rounded">edit</span></button><button class="note-delete-btn note-action-btn" data-nid="' + n.id + '" title="Delete Note"><span class="material-symbols-rounded">delete</span></button></div>' : '') +
      '</div>';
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
    loadPerformance();loadHighImpact();loadTimeline();loadWorkload();loadAuditLog();populateAdminDropdowns();loadTeamDirectory();
    loadDivisionReviewers();loadMonthlyReports();populateAdminSelects();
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

async function loadPerformance(){try{var dr=getPerfDateRange();if(!dr.from||!dr.to)return;var q='from_date='+dr.from+'&to_date='+dr.to;if(selectedPerfUsers.length>0)q+='&user_ids='+selectedPerfUsers.join(',');var d=await api('/performance/summary?'+q);document.getElementById('widgetTeamScoreVal').textContent=d.on_time_rate+'%';var ps=document.getElementById('perfSummary');ps.innerHTML='<div class="perf-stat highlight"><div class="perf-stat-value">'+d.total_completed+'</div><div class="perf-stat-label">Completed</div></div><div class="perf-stat"><div class="perf-stat-value">'+d.avg_completion_days+'d</div><div class="perf-stat-label">Avg Turnaround</div></div><div class="perf-stat"><div class="perf-stat-value">'+d.on_time_rate+'%</div><div class="perf-stat-label">On-Time Rate</div></div><div class="perf-stat"><div class="perf-stat-value">'+d.streak_days+'</div><div class="perf-stat-label">Day Streak</div></div>';if(d.priority_breakdown&&d.priority_breakdown.length&&typeof echarts!=='undefined'){var chartEl = document.getElementById('priorityChart');if(chartEl){var existing = echarts.getInstanceByDom(chartEl);if (existing) existing.dispose();var c=echarts.init(chartEl,'dark');var cl={low:'#10b981',medium:'#f59e0b',high:'#f97316',critical:'#f43f5e'};c.setOption({backgroundColor:'transparent',tooltip:{trigger:'item'},legend:{bottom:10,textStyle:{color:'#9ca3b4'}},series:[{type:'pie',radius:['40%','70%'],itemStyle:{borderRadius:8,borderColor:'#0a0a0e',borderWidth:2},label:{show:false},emphasis:{label:{show:true,fontSize:14,fontWeight:'bold'}},data:d.priority_breakdown.map(function(p){return{value:p.count,name:(p.priority||'none').charAt(0).toUpperCase()+(p.priority||'none').slice(1),itemStyle:{color:cl[p.priority]||'#6366f1'}}})}]});window.addEventListener('resize',function(){c.resize()});setTimeout(function(){c.resize()}, 150);}}}catch(e){console.error('Perf error:',e)}}

async function loadHighImpact(){try{var dr=getPerfDateRange();var d=await api('/performance/high-impact?from_date='+dr.from+'&to_date='+dr.to+'&limit=10');var l=document.getElementById('highImpactList');if(!d.length){l.innerHTML='<div class="admin-empty"><span class="material-symbols-rounded">star</span>No high-impact completions</div>';return}l.innerHTML=d.map(function(t,i){return'<div class="high-impact-item"><span class="hi-rank">#'+(i+1)+'</span><div class="hi-info"><h4>'+escapeHtml(t.title)+'</h4><p>'+escapeHtml(t.board_name||'')+' · '+escapeHtml(t.assigned_to_name||'Unassigned')+' · '+(t.time_to_complete_days||0)+' days</p></div><div class="hi-meta"><span>'+getPriorityDot(t.priority)+'</span></div></div>'}).join('')}catch(e){}}

async function renderGanttChart(domId, boardIdFilter) {
  try {
    var d = await api('/performance/timeline');
    var el = document.getElementById(domId);
    if (!el) return;
    if (!d.length || typeof echarts === 'undefined') {
      el.innerHTML = '<div class="admin-empty"><span class="material-symbols-rounded">timeline</span>No timeline data</div>';
      return;
    }

    if (boardIdFilter) {
      d = d.filter(function(b) { return b.id === boardIdFilter; });
    }

    // ── Safe date parser ──────────────────────────────────────────────────────
    function pd(str) {
      if (!str) return null;
      var t = new Date(String(str).replace(' ', 'T'));
      return isNaN(t.getTime()) ? null : t;
    }

    var today = new Date(); today.setHours(23, 59, 59, 0);

    // Get input date limits
    var fromVal = document.getElementById('timelineFromDate')?.value;
    var toVal = document.getElementById('timelineToDate')?.value;

    var cats = [], sd = [];
    var minTs = null, maxTs = null;

    // First scan to determine overall range boundaries
    d.forEach(function(b) {
      var s = pd(b.planned_start_date) || pd(b.actual_start) || pd(b.created_at);
      var e = pd(b.planned_end_date) || pd(b.actual_end) || pd(b.due_date) || today;
      if (!s) return;
      if (s.getTime() >= e.getTime()) e = new Date(s.getTime() + 86400000);
      if (s.getFullYear() < 2020 || e.getFullYear() > 2040) return;
      
      if (minTs === null || s.getTime() < minTs) minTs = s.getTime();
      if (maxTs === null || e.getTime() > maxTs) maxTs = e.getTime();
    });

    var tfInput = document.getElementById('timelineFromDate');
    var ttInput = document.getElementById('timelineToDate');
    // Populate inputs on initial load if they are empty
    if (tfInput && !tfInput.dataset.initialized && !fromVal && minTs) {
      tfInput.value = new Date(minTs).toISOString().split('T')[0];
      tfInput.dataset.initialized = 'true';
      fromVal = tfInput.value;
    }
    if (ttInput && !ttInput.dataset.initialized && !toVal && maxTs) {
      ttInput.value = new Date(maxTs).toISOString().split('T')[0];
      ttInput.dataset.initialized = 'true';
      toVal = ttInput.value;
    }

    // Stripe drawing helper function
    function createStripePattern(bg, fg) {
      var canvas = document.createElement('canvas');
      canvas.width = 16; canvas.height = 16;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, 16, 16);
      ctx.strokeStyle = fg; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(0, 16); ctx.lineTo(16, 0); ctx.stroke();
      return canvas;
    }

    var fromLimit = (fromVal && !boardIdFilter) ? new Date(fromVal + 'T00:00:00') : null;
    var toLimit = (toVal && !boardIdFilter) ? new Date(toVal + 'T23:59:59') : null;

    // Now populate filtered categories and series data
    d.forEach(function(b) {
      var s = pd(b.planned_start_date) || pd(b.actual_start) || pd(b.created_at);
      var e = pd(b.planned_end_date) || pd(b.actual_end) || pd(b.due_date) || today;
      if (!s) return;
      if (s.getTime() >= e.getTime()) e = new Date(s.getTime() + 86400000);
      if (s.getFullYear() < 2020 || e.getFullYear() > 2040) return;

      var extDate = pd(b.extended_end_date);
      var extTs = extDate ? extDate.getTime() : null;
      var delayReason = b.delay_reason || '';

      var maxEndTime = extTs && extTs > e.getTime() ? extTs : e.getTime();

      // Filter boards overlapping with user selected date limits
      if (fromLimit && maxEndTime < fromLimit.getTime()) return;
      if (toLimit && s.getTime() > toLimit.getTime()) return;

      cats.push(b.name);
      var sc = { not_started:'#475569', in_progress:'#fbbf24', completed_on_time:'#10b981',
                 completed_early:'#10b981', completed_late:'#f97316', overdue:'#f43f5e' };
      sd.push({
        name: b.name,
        value: [sd.length, s.getTime(), e.getTime(), b.completion_pct || 0, extTs, delayReason],
        itemStyle: { color: sc[b.timeline_status] || '#6366f1' }
      });
    });

    if (!sd.length) {
      el.innerHTML = '<div class="admin-empty"><span class="material-symbols-rounded">timeline</span>No timeline data within selected range</div>';
      return;
    }

    // Re-evaluate limits after filtering
    var filteredStartTimes = sd.map(function(b) { return b.value[1]; });
    var filteredEndTimes = sd.map(function(b) { return b.value[4] || b.value[2]; });
    var fMinTs = Math.min.apply(null, filteredStartTimes);
    var fMaxTs = Math.max.apply(null, filteredEndTimes);

    var xMin = fromLimit ? fromLimit.getTime() : fMinTs - 86400000 * 2;
    var xMax = toLimit ? toLimit.getTime() : fMaxTs + 86400000 * 3;

    var existing = echarts.getInstanceByDom(el);
    if (existing) existing.dispose();
    var chart = echarts.init(el, 'dark');
    
    var stripePatterns = {
      developer_delay: chart.getZr() ? 'rgba(244,63,94,0.3)' : null,
      non_developer_delay: chart.getZr() ? 'rgba(59,130,246,0.3)' : null
    };

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: { 
        trigger: 'item',
        formatter: function(p) {
          var v = p.data;
          var delayInfo = '';
          if (v.value[4]) {
            var reasonText = v.value[5] === 'developer_delay' ? 'Developer Delay' : 'Non-Developer Delay';
            delayInfo = '<br/><span style="color:#f43f5e;font-weight:bold">' + reasonText + ' until ' + new Date(v.value[4]).toLocaleDateString() + '</span>';
          }
          return '<div style="font-family:\'DM Sans\',sans-serif;padding:0.4rem;line-height:1.6">' +
            '<b style="color:#fff;font-size:0.85rem">' + escapeHtml(v.name) + '</b><br/>' +
            '<span style="color:#94a3b8">Progress:</span> ' + v.value[3] + '%<br/>' +
            '<span style="color:#94a3b8">Duration:</span> ' + new Date(v.value[1]).toLocaleDateString() + ' – ' + new Date(v.value[2]).toLocaleDateString() +
            delayInfo +
            '</div>';
        },
        backgroundColor: 'rgba(15, 23, 42, 0.85)',
        borderColor: 'rgba(255,255,255,0.08)',
        borderWidth: 1,
        textStyle: { color: '#e2e8f0' }
      },
      grid: { left: 120, right: 30, top: '8%', bottom: '12%', containLabel: true },
      xAxis: { 
        type: 'time', 
        min: xMin, 
        max: xMax,
        axisLabel: { 
          color: '#94a3b8', 
          fontSize: 10, 
          fontFamily: 'Sora, sans-serif',
          hideOverlap: true,
          formatter: function(value) {
            var date = new Date(value);
            return (date.getMonth() + 1) + '/' + date.getDate();
          }
        },
        axisLine:  { lineStyle: { color: 'rgba(255,255,255,0.05)' } },
        splitLine: { show: true, lineStyle: { color: 'rgba(255,255,255,0.025)', type: 'dashed' } }
      },
      yAxis: { 
        type: 'category', 
        data: cats,
        axisLabel: { color: '#94a3b8', fontSize: 11, fontFamily: 'Sora, sans-serif' },
        axisLine:  { lineStyle: { color: 'rgba(255,255,255,0.05)' } },
        splitLine: { show: true, lineStyle: { color: 'rgba(255,255,255,0.02)', type: 'solid' } }
      },
      series: [{ 
        type: 'custom',
        renderItem: function(params, api) {
          var idx = api.value(0);
          var st  = api.coord([api.value(1), idx]);
          var en  = api.coord([api.value(2), idx]);
          var h   = api.size([0, 1])[1] * 0.6;
          var w   = Math.max(en[0] - st[0], 8);
          var pct = (api.value(3) || 0) / 100;
          
          var rect = { x: st[0], y: st[1]-h/2, width: w, height: h, r: 6 };
          var clippedRect = echarts.graphic.clipRectByRect(rect, {
            x: params.coordSys.x,
            y: params.coordSys.y,
            width: params.coordSys.width,
            height: params.coordSys.height
          });
          
          if (!clippedRect) return;

          var color = api.visual('color') || '#6366f1';
          var children = [
            { 
              type: 'rect', 
              shape: clippedRect,
              style: {
                fill: 'rgba(15, 23, 42, 0.45)',
                stroke: 'rgba(255, 255, 255, 0.08)',
                lineWidth: 1
              } 
            },
            { 
              type: 'rect', 
              shape: Object.assign({}, clippedRect, { width: clippedRect.width * pct }),
              style: { fill: 'rgba(255, 255, 255, 0.06)' } 
            },
            {
              type: 'rect',
              shape: {
                x: clippedRect.x,
                y: clippedRect.y,
                width: Math.min(5, clippedRect.width),
                height: clippedRect.height,
                r: [6, 0, 0, 6]
              },
              style: {
                fill: color
              }
            }
          ];

          var extVal = api.value(4);
          var delayReason = api.value(5);
          if (extVal && extVal > api.value(2)) {
            var extSt = api.coord([api.value(2), idx]);
            var extEn = api.coord([extVal, idx]);
            var extW = Math.max(extEn[0] - extSt[0], 4);
            
            var extRect = { x: extSt[0], y: extSt[1]-h/2, width: extW, height: h };
            var clippedExtRect = echarts.graphic.clipRectByRect(extRect, {
              x: params.coordSys.x,
              y: params.coordSys.y,
              width: params.coordSys.width,
              height: params.coordSys.height
            });
            
            if (clippedExtRect) {
              var stripeColor = delayReason === 'developer_delay' ? '#ef4444' : '#3b82f6';
              var patternColor1 = 'rgba(15, 23, 42, 0.6)';
              var patternColor2 = stripeColor;
              var stripesPattern = {
                image: createStripePattern(patternColor1, patternColor2),
                repeat: 'repeat'
              };
              
              children.push({
                type: 'rect',
                shape: clippedExtRect,
                style: {
                  fill: stripesPattern || stripeColor,
                  stroke: stripeColor,
                  lineWidth: 1
                }
              });
            }
          }

          return { type: 'group', children: children };
        },
        data: sd, 
        encode: { x: [1, 2], y: 0 }
      }]
    });

    document.querySelectorAll('.timeline-zoom-btn').forEach(function(btn) {
      btn.onclick = function() {
        document.querySelectorAll('.timeline-zoom-btn').forEach(function(b) { b.classList.remove('active'); });
        btn.classList.add('active');
        var start;
        if (btn.dataset.zoom === 'week') {
          start = maxTs - 86400000 * 7;
        } else {
          start = maxTs - 86400000 * 30;
        }
        chart.setOption({ xAxis: { min: start, max: maxTs + 86400000 * 2 } });
      };
    });

    window.addEventListener('resize', function() { chart.resize(); });
    setTimeout(function() { chart.resize(); }, 150);
  } catch(e) { console.error('Timeline error:', e); }
}

async function loadTimeline() {
  await renderGanttChart('timelineChart');
}

async function loadWorkload(){try{if(typeof echarts==='undefined')return;var allTasks=await api('/tasks?all_boards=1');var wl={};users.forEach(function(u){wl[u.id]={name:u.display_name,todo:0,in_progress:0,done:0}});allTasks.forEach(function(t){if(t.assigned_to&&wl[t.assigned_to]){wl[t.assigned_to][t.status]=(wl[t.assigned_to][t.status]||0)+1}});var data=Object.values(wl).filter(function(u){return u.todo+u.in_progress+u.done>0});if(!data.length){document.getElementById('workloadChart').innerHTML='<div class="admin-empty"><span class="material-symbols-rounded">group_work</span>No workload data</div>';return}var chartEl = document.getElementById('workloadChart');if(chartEl){var existing = echarts.getInstanceByDom(chartEl);if (existing) existing.dispose();var c=echarts.init(chartEl,'dark');c.setOption({backgroundColor:'transparent',tooltip:{trigger:'axis',axisPointer:{type:'shadow'}},legend:{data:['To Do','In Progress','Done'],bottom:5,textStyle:{color:'#9ca3b4'}},grid:{left:'10%',right:'5%',top:'5%',bottom:'20%'},xAxis:{type:'category',data:data.map(function(d){return d.name}),axisLabel:{color:'#9ca3b4',fontSize:11}},yAxis:{type:'value',axisLabel:{color:'#636b80'},splitLine:{lineStyle:{color:'rgba(255,255,255,0.05)'}}},series:[{name:'To Do',type:'bar',stack:'total',data:data.map(function(d){return d.todo}),itemStyle:{color:'#6366f1',borderRadius:[0,0,0,0]}},{name:'In Progress',type:'bar',stack:'total',data:data.map(function(d){return d.in_progress}),itemStyle:{color:'#f59e0b'}},{name:'Done',type:'bar',stack:'total',data:data.map(function(d){return d.done}),itemStyle:{color:'#10b981',borderRadius:[4,4,0,0]}}]});window.addEventListener('resize',function(){c.resize()});setTimeout(function(){c.resize()}, 150);}}catch(e){console.error('Workload error:',e)}}

async function loadAuditLog(){try{var t=document.getElementById('auditTypeFilter').value;var u=document.getElementById('auditUserFilter').value;var q='?limit=50';if(t)q+='&event_type='+t;if(u)q+='&user_id='+u;var logs=await api('/audit'+q);var l=document.getElementById('auditLogList');if(!logs.length){l.innerHTML='<div class="admin-empty"><span class="material-symbols-rounded">shield</span>No audit events</div>';return}var ic={board_created:'\u2728',board_approved:'\u2705',board_rejected:'\u274C',task_verified:'\u2611\uFE0F',task_sent_back:'\u21A9\uFE0F'};l.innerHTML=logs.map(function(x){return'<div class="audit-item"><div class="audit-icon">'+(ic[x.event_type]||'\uD83D\uDCCB')+'</div><div class="audit-content"><p>'+escapeHtml(x.details)+'</p><div class="audit-meta">'+escapeHtml(x.actor_name||'System')+' \u00B7 '+formatTimeAbsolute(x.timestamp)+'</div></div></div>'}).join('')}catch(e){}}
document.getElementById('auditTypeFilter').addEventListener('change',loadAuditLog);
document.getElementById('auditUserFilter').addEventListener('change',loadAuditLog);
var tf = document.getElementById('timelineFromDate');
if (tf) tf.addEventListener('change', loadTimeline);
var tt = document.getElementById('timelineToDate');
if (tt) tt.addEventListener('change', loadTimeline);

/* ===== LOGS ===== */
var lastLogsHtml='';
window.currentBoardLogs = [];

function populateLogUserFilter() {
  var sel = document.getElementById('logUserFilter');
  if (!sel) return;
  sel.innerHTML = '<option value="">All Users</option>' + users.map(function(u) {
    return '<option value="' + u.id + '">' + escapeHtml(u.display_name) + '</option>';
  }).join('');
}

async function loadLogs(silent) {
  try {
    var logs = await api('/logs?board_id=' + currentBoardId);
    window.currentBoardLogs = logs;
    renderLogs(silent);
  } catch(e) {
    if (!silent) throw e;
  }
}

function renderLogs(silent) {
  var logs = window.currentBoardLogs || [];
  var c = document.getElementById('logsList');
  if (!c) return;

  var search = document.getElementById('logSearchInput').value.toLowerCase().trim();
  var userId = document.getElementById('logUserFilter').value;
  var actionGroup = document.getElementById('logActionFilter').value;

  var filtered = logs.filter(function(l) {
    if (userId && String(l.user_id) !== String(userId)) return false;

    if (actionGroup) {
      var act = l.action || '';
      if (actionGroup === 'created' && !act.includes('created')) return false;
      if (actionGroup === 'status' && !act.includes('status')) return false;
      if (actionGroup === 'note' && !act.includes('note')) return false;
      if (actionGroup === 'report' && !act.includes('report')) return false;
    }

    if (search) {
      var details = (l.details || '').toLowerCase();
      var userName = (l.user_name || 'System').toLowerCase();
      if (!details.includes(search) && !userName.includes(search)) return false;
    }

    return true;
  });

  if (!filtered.length) {
    var h = '<div class="column-empty"><span class="material-symbols-rounded empty-icon">inbox</span><p>No activity logs found</p></div>';
    if (silent && h === lastLogsHtml) return;
    lastLogsHtml = h;
    c.innerHTML = h;
    return;
  }

  var html = filtered.map(function(l) {
    var initials = (l.user_name || 'System').charAt(0).toUpperCase();
    var avatarStyle = l.user_name ? 'background:var(--gradient-brand);' : 'background:var(--text-muted);';
    return '<div class="log-entry" style="display: flex; gap: 1rem; padding: 1rem; border-bottom: 1px solid var(--border-subtle); align-items: flex-start;">' +
      '<div class="log-avatar" style="width: 32px; height: 32px; border-radius: 50%; ' + avatarStyle + ' color: white; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.8rem; flex-shrink: 0; box-shadow: 0 2px 8px rgba(0,0,0,0.2);">' + initials + '</div>' +
      '<div class="log-content" style="flex: 1; min-width: 0;">' +
        '<div class="log-text" style="font-size: 0.85rem; line-height: 1.4; color: var(--text-primary);">' + escapeHtml(l.details) + '</div>' +
        '<div class="log-meta" style="font-size: 0.72rem; color: var(--text-muted); margin-top: 0.35rem; display: flex; align-items: center; gap: 0.4rem;">' +
          '<span class="log-icon-mini ' + getLogIconClass(l.action) + '" style="font-size: 0.9rem;">' + getLogEmoji(l.action) + '</span>' +
          '<span style="font-weight:600; color:var(--text-secondary);">' + escapeHtml(l.user_name || 'System') + '</span> · ' +
          '<span>' + formatTimeAbsolute(l.timestamp) + '</span>' +
        '</div>' +
      '</div>' +
    '</div>';
  }).join('');

  if (silent && html === lastLogsHtml) return;
  lastLogsHtml = html;
  c.innerHTML = html;
}

// Bind Log View Event Listeners
document.getElementById('logSearchInput').addEventListener('input', function() { renderLogs(); });
document.getElementById('logUserFilter').addEventListener('change', function() { renderLogs(); });
document.getElementById('logActionFilter').addEventListener('change', function() { renderLogs(); });

function getLogIconClass(a){if(a.includes('created'))return'created';if(a.includes('status'))return'status';if(a.includes('deleted'))return'deleted';if(a.includes('report'))return'report';if(a.includes('note'))return'note';return'updated'}
function getLogEmoji(a){if(a.includes('created'))return'\u2728';if(a.includes('status'))return'\uD83D\uDD04';if(a.includes('deleted'))return'\uD83D\uDDD1\uFE0F';if(a.includes('report'))return'\uD83D\uDCCA';if(a.includes('note'))return'\uD83D\uDCDD';if(a.includes('verif'))return'\u2705';return'\u270F\uFE0F'}

/* ===== REPORTS ===== */
var lastReportsHtml='';
async function loadReports(silent){try{var r=await api('/reports?board_id='+currentBoardId);var l=document.getElementById('reportsList');
var countVal = document.getElementById('reportsCountVal');
if (countVal) countVal.textContent = r.length;

if(!r.length){var h='<p style="color:var(--text-muted);font-size:0.82rem;padding:0.5rem">No reports yet</p>';if(silent&&h===lastReportsHtml)return;lastReportsHtml=h;l.innerHTML=h;return}var html=r.map(function(x){return'<div class="report-item" onclick="viewReport(\''+x.filename+'\')"><div class="report-name"><span class="material-symbols-rounded" style="font-size:1rem">description</span> '+x.date+'</div><div class="report-date">'+new Date(x.created).toLocaleString()+'</div></div>'}).join('');if(silent&&html===lastReportsHtml)return;lastReportsHtml=html;l.innerHTML=html}catch(e){if(!silent)throw e}}
window.viewReport=async function(f){document.querySelectorAll('.report-item').forEach(function(e){e.classList.remove('active')});if(event)event.currentTarget.classList.add('active');try{var d=await api('/reports/'+f+'?board_id='+currentBoardId);document.getElementById('reportContent').innerHTML=marked.parse(d.content);window.currentViewingReportMarkdown=d.content;window.currentViewingReportTitle=f.replace('.md','');var db=document.getElementById('downloadPdfBtn');if(db)db.style.display='inline-flex'}catch(e){toast(e.message,'error')}};
document.getElementById('generateReportBtn').addEventListener('click',async function(){var b=this;if(b.disabled)return;b.disabled=true;b.innerHTML='<span class="material-symbols-rounded" style="font-size:1rem">hourglass_top</span> Generating...';try{var r=await api('/reports/generate',{method:'POST',body:JSON.stringify({board_id:currentBoardId})});if(r.skipped)toast('Report up-to-date','info');else toast('Report generated');await loadReports()}catch(e){toast(e.message,'error')}finally{b.disabled=false;b.innerHTML='<span class="material-symbols-rounded" style="font-size:1rem">bolt</span> Generate AI Report'}});

/* ===== DAILY REPORT ===== */
async function loadDailyReport(){try{var d=await api('/reports/daily?board_id='+currentBoardId);
var completedEl = document.getElementById('reportsCompletedVal');
var progressEl = document.getElementById('reportsInProgressVal');
if (completedEl) completedEl.textContent = d.summary.completed_today || 0;
if (progressEl) progressEl.textContent = d.summary.total_in_progress || 0;

var h=document.getElementById('dailyReportHeader');h.innerHTML='<div class="dr-stat"><div class="dr-stat-value">'+d.summary.completed_today+'</div><div class="dr-stat-label">Completed Today</div></div><div class="dr-stat"><div class="dr-stat-value">'+d.summary.total_in_progress+'</div><div class="dr-stat-label">In Progress</div></div><div class="dr-stat"><div class="dr-stat-value"'+(d.summary.total_overdue>0?' style="color:var(--accent-rose)"':'')+'>'+d.summary.total_overdue+'</div><div class="dr-stat-label">Overdue</div></div><div class="dr-stat"><div class="dr-stat-value">'+d.summary.completion_rate+'%</div><div class="dr-stat-label">Completion Rate</div></div>';var s=d.sections,html='';if(s.completed.length)html+='<div class="dr-section"><div class="dr-section-title"><span class="material-symbols-rounded">check_circle</span> Completed</div>'+s.completed.map(function(t){return drTask(t)}).join('')+'</div>';if(s.in_progress.length)html+='<div class="dr-section"><div class="dr-section-title"><span class="material-symbols-rounded">pending</span> In Progress</div>'+s.in_progress.map(function(t){return drTask(t)}).join('')+'</div>';if(s.overdue.length)html+='<div class="dr-section"><div class="dr-section-title" style="color:var(--accent-rose)"><span class="material-symbols-rounded">warning</span> Overdue</div>'+s.overdue.map(function(t){return drTask(t)}).join('')+'</div>';if(s.upcoming.length)html+='<div class="dr-section"><div class="dr-section-title"><span class="material-symbols-rounded">upcoming</span> Due Tomorrow</div>'+s.upcoming.map(function(t){return drTask(t)}).join('')+'</div>';document.getElementById('dailyReportSections').innerHTML=html||'<div class="admin-empty"><span class="material-symbols-rounded">analytics</span>No report data for today</div>'}catch(e){}}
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

  // ── Overlay approach — the only fully reliable html2canvas capture method ──
  //
  // All previous attempts failed for two compounding reasons:
  //
  //  1. opacity:0 / visibility:hidden on the PARENT are inherited through the
  //     rendering tree — html2canvas paints children as transparent too, causing
  //     blank columns even though the HTML layout is correct.
  //
  //  2. windowWidth:794 forced a virtual-viewport reflow. Because #pdfWrapper had
  //     no explicit width it stretched to 100vw, then collapsed to 794px during
  //     the reflow, which shrinks table cells that have no explicit pixel width
  //     (the left <td>) to near-zero while the fixed right <td width="220px">
  //     survives — exactly matching what the PDFs showed.
  //
  // Fix: capture the element at full opacity (opacity:1) with no windowWidth
  // override. A full-screen dark overlay (z-index 99998) hides the element from
  // the user during the ~2-frame capture window so there is no visible flash.
  // #pdfWrapper now has an explicit width:794px in the HTML, preventing reflow.

  // Build loading overlay
  var overlay = document.createElement('div');
  overlay.style.cssText = [
    'position:fixed', 'inset:0', 'z-index:99998',
    'background:rgba(7,13,26,0.92)',
    'display:flex', 'align-items:center', 'justify-content:center',
    'backdrop-filter:blur(4px)'
  ].join(';');
  overlay.innerHTML =
    '<div style="display:flex;flex-direction:column;align-items:center;gap:14px;">' +
      '<div style="width:36px;height:36px;border:3px solid rgba(255,255,255,0.12);' +
           'border-top-color:#3b6ef8;border-radius:50%;animation:spin 0.7s linear infinite;"></div>' +
      '<span style="color:#e8edf5;font-family:Arial,sans-serif;font-size:0.9rem;' +
           'font-weight:600;letter-spacing:0.02em;">Generating PDF…</span>' +
    '</div>';
  // Spinner keyframe
  if (!document.getElementById('_pdfSpinStyle')) {
    var ss = document.createElement('style');
    ss.id = '_pdfSpinStyle';
    ss.textContent = '@keyframes spin{to{transform:rotate(360deg)}}';
    document.head.appendChild(ss);
  }
  document.body.appendChild(overlay);

  // Save current wrapper position
  var prevPos   = wrapper.style.position;
  var prevLeft  = wrapper.style.left;
  var prevTop   = wrapper.style.top;
  var prevZ     = wrapper.style.zIndex;

  // Move wrapper to (0,0) at FULL opacity — html2canvas can see everything
  wrapper.style.position = 'fixed';
  wrapper.style.left     = '0px';
  wrapper.style.top      = '0px';
  wrapper.style.zIndex   = '99999';  // above the overlay so html2canvas captures it

  function restoreWrapper() {
    wrapper.style.position = prevPos;
    wrapper.style.left     = prevLeft;
    wrapper.style.top      = prevTop;
    wrapper.style.zIndex   = prevZ;
    if (document.body.contains(overlay)) document.body.removeChild(overlay);
  }

  // Two rAFs: first applies styles, second waits for browser layout pass
  requestAnimationFrame(function() {
    requestAnimationFrame(function() {
      var filename = (title || 'report').replace(/[^a-z0-9]/gi, '_').toLowerCase() + '.pdf';
      var opt = {
        margin:      [10, 0, 10, 0],
        filename:    filename,
        image:       { type: 'jpeg', quality: 0.98 },
        html2canvas: {
          scale:    2,
          useCORS:  true,
          logging:  false,
          scrollX:  0,
          scrollY:  0
          // No windowWidth — let html2canvas use the element's natural rendered width
        },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
      };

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

/* ===== GIT DASHBOARD ===== */
function updateGitTabVisibility() {
  var cur = boards.find(function(b) { return b.id === currentBoardId; });
  var gitTab = document.getElementById('navGit');
  if (cur && cur.git_server_url && cur.repo_path) {
    gitTab.style.display = 'inline-flex';
  } else {
    gitTab.style.display = 'none';
    // If user is on git view and git is now unconfigured, switch to board view
    if (currentView === 'git') {
      document.getElementById('navBoard').click();
    }
  }
}

async function loadGitDashboard() {
  var notConfigured = document.getElementById('gitNotConfigured');
  var dashboard = document.getElementById('gitDashboard');
  var indicator = document.getElementById('gitDashConnectionIndicator');
  var loadingEl = document.getElementById('gitLoading');
  var errorState = document.getElementById('gitErrorState');
  var repoUrlBadge = document.getElementById('gitRepoUrlBadge');

  // Show loading
  notConfigured.style.display = 'none';
  dashboard.style.display = 'none';
  errorState.style.display = 'none';
  loadingEl.style.display = 'block';
  indicator.className = 'git-connection-indicator';
  indicator.textContent = '';

  try {
    var data = await api('/boards/' + currentBoardId + '/git-info');

    loadingEl.style.display = 'none';

    if (!data.configured) {
      notConfigured.style.display = 'block';
      dashboard.style.display = 'none';
      repoUrlBadge.style.display = 'none';
      return;
    }

    notConfigured.style.display = 'none';
    dashboard.style.display = 'block';
    indicator.className = 'git-connection-indicator connected';
    indicator.textContent = 'Connected';

    // Show repo URL badge
    var curBoard = boards.find(function(b) { return b.id === currentBoardId; });
    if (curBoard && curBoard.repo_path) {
      repoUrlBadge.style.display = 'inline-block';
      repoUrlBadge.textContent = curBoard.repo_path;
      repoUrlBadge.title = curBoard.repo_path;
    } else {
      repoUrlBadge.style.display = 'none';
    }

    // Status Bar
    if (data.repoInfo) {
      document.getElementById('gitCurrentBranch').textContent = data.repoInfo.currentBranch || '\u2014';
      var isClean = data.repoInfo.status && data.repoInfo.status.clean;
      var wtEl = document.getElementById('gitWorkingTree');
      wtEl.textContent = isClean ? 'Clean' : 'Modified';
      wtEl.style.color = isClean ? 'var(--accent-emerald)' : 'var(--accent-amber)';
      var branchList = data.repoInfo.branches || [];
      document.getElementById('gitBranchCount').textContent = branchList.length;

      // File changes
      var changesSection = document.getElementById('gitChangesSection');
      var changesList = document.getElementById('gitChangesList');
      var changesCount = document.getElementById('gitChangesCount');
      var allChanges = [];
      if (data.repoInfo.status) {
        (data.repoInfo.status.modified || []).forEach(function(f) { allChanges.push({ file: f, type: 'modified' }); });
        (data.repoInfo.status.untracked || []).forEach(function(f) { allChanges.push({ file: f, type: 'untracked' }); });
        (data.repoInfo.status.staged || []).forEach(function(f) { allChanges.push({ file: f, type: 'staged' }); });
      }
      if (allChanges.length > 0) {
        changesSection.style.display = 'block';
        changesCount.textContent = allChanges.length + ' file' + (allChanges.length !== 1 ? 's' : '');
        changesList.innerHTML = allChanges.map(function(c) {
          var label = c.type === 'modified' ? 'M' : (c.type === 'untracked' ? 'U' : 'S');
          var diffBtn = c.type === 'modified' ? '<span class="material-symbols-rounded" onclick="viewDiff(null, \'' + escapeHtml(c.file).replace(/'/g, "\\'") + '\')" style="font-size:1rem; cursor:pointer; color:var(--accent-indigo); margin-left:0.5rem;" title="View file diff">difference</span>' : '';
          return '<div class="git-change-item" style="display:flex; align-items:center; justify-content:space-between; width:100%;">' +
            '<div style="display:flex; align-items:center; gap:0.5rem;">' +
              '<span class="git-change-badge ' + c.type + '">' + label + '</span>' +
              '<span>' + escapeHtml(c.file) + '</span>' +
            '</div>' +
            diffBtn +
          '</div>';
        }).join('');
      } else {
        changesSection.style.display = 'none';
      }
    }

    // Commits
    var commitsList = document.getElementById('gitCommitsList');
    var commitTotal = document.getElementById('gitCommitTotal');
    if (data.commits && data.commits.length) {
      document.getElementById('gitLatestCommit').textContent = (data.commits[0].shortHash || data.commits[0].hash || '').substring(0, 7);
      commitTotal.textContent = data.commits.length + ' commit' + (data.commits.length !== 1 ? 's' : '');
      commitsList.innerHTML = data.commits.map(function(c) {
        var hash = escapeHtml((c.shortHash || c.hash || '').substring(0, 7));
        var fullHash = escapeHtml(c.hash || c.shortHash || '');
        return '<div class="git-commit-item" style="display:flex; justify-content:space-between; align-items:center; width:100%; gap:1rem;">' +
          '<div style="display:flex; align-items:center; gap:0.5rem; flex:1;">' +
            '<div class="git-commit-dot-wrap"><div class="git-commit-dot"></div><div class="git-commit-line"></div></div>' +
            '<div class="git-commit-content">' +
              '<div class="git-commit-message">' + escapeHtml(c.message) + '</div>' +
              '<div class="git-commit-meta">' +
                '<span class="git-commit-hash" onclick="navigator.clipboard.writeText(\'' + fullHash + '\');toast(\'Copied ' + hash + '\',\'success\')" title="Click to copy full hash" style="cursor:pointer; color:var(--accent-indigo); text-decoration:underline;">' + hash + '</span>' +
                '<span class="git-commit-author" style="margin-left:0.5rem;">' + escapeHtml(c.author || 'Unknown') + '</span>' +
                '<span class="git-commit-date-sep" style="margin-left:0.5rem;">' + formatGitDate(c.date) + '</span>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div style="display:inline-flex; gap:0.4rem;">' +
            '<button class="btn btn-xs btn-secondary" onclick="viewDiff(\'' + fullHash + '\')" title="Inspect commit changes" style="background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.1); color:var(--accent-indigo); cursor:pointer; padding:0.25rem 0.5rem; border-radius:4px; font-size:0.75rem; display:inline-flex; align-items:center; gap:0.25rem; white-space:nowrap;">' +
              '<span class="material-symbols-rounded" style="font-size:0.9rem;">visibility</span> Diff' +
            '</button>' +
            '<button class="btn btn-xs btn-secondary" onclick="checkoutCommit(\'' + fullHash + '\')" title="Checkout this commit version" style="background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.1); color:#fff; cursor:pointer; padding:0.25rem 0.5rem; border-radius:4px; font-size:0.75rem; display:inline-flex; align-items:center; gap:0.25rem; white-space:nowrap;">' +
              '<span class="material-symbols-rounded" style="font-size:0.9rem;">history_toggle_off</span> Checkout' +
            '</button>' +
          '</div>' +
        '</div>';
      }).join('');
    } else {
      commitTotal.textContent = '';
      commitsList.innerHTML = '<div class="admin-empty" style="padding:2rem"><span class="material-symbols-rounded">history</span> No commits found</div>';
    }

    // Branches
    var branchesList = document.getElementById('gitBranchesList');
    var branchData = data.branches || (data.repoInfo && data.repoInfo.branches ? data.repoInfo.branches.map(function(b) { return { name: b, isCurrent: b === data.repoInfo.currentBranch }; }) : []);
    if (branchData.length) {
      branchesList.innerHTML = branchData.map(function(b) {
        var name = typeof b === 'string' ? b : b.name;
        var isCurrent = typeof b === 'string' ? (name === (data.repoInfo && data.repoInfo.currentBranch)) : b.isCurrent;
        var lastCommit = (b.lastCommitHash || b.lastCommit || '');
        if (lastCommit) lastCommit = lastCommit.substring(0, 7);
        return '<div class="git-branch-item ' + (isCurrent ? 'current' : '') + '" style="display: flex; justify-content: space-between; align-items: center;">' +
          '<div class="git-branch-item-left">' +
            '<span class="material-symbols-rounded git-branch-item-icon">' + (isCurrent ? 'radio_button_checked' : 'radio_button_unchecked') + '</span>' +
            '<span class="git-branch-item-name">' + escapeHtml(name) + '</span>' +
            (isCurrent ? '<span class="git-branch-item-current-tag">HEAD</span>' : '') +
          '</div>' +
          '<div style="display: flex; align-items: center; gap: 0.5rem;">' +
            (!isCurrent ? '<button class="git-branch-action-btn checkout-btn" data-branch="' + escapeHtml(name) + '" title="Checkout Branch" style="background:none; border:none; color:var(--text-muted); cursor:pointer; padding:0.2rem; border-radius:4px; display:flex; align-items:center;"><span class="material-symbols-rounded" style="font-size: 1rem;">login</span></button>' : '') +
            (!isCurrent ? '<button class="git-branch-action-btn delete-btn" data-branch="' + escapeHtml(name) + '" title="Delete Branch" style="background:none; border:none; color:var(--text-muted); cursor:pointer; padding:0.2rem; border-radius:4px; display:flex; align-items:center;"><span class="material-symbols-rounded" style="font-size: 1rem; color:var(--accent-rose);">delete</span></button>' : '') +
            (lastCommit ? '<span class="git-branch-item-meta">' + escapeHtml(lastCommit) + '</span>' : '') +
          '</div>' +
        '</div>';
      }).join('');

      // Bind Checkout click listeners
      branchesList.querySelectorAll('.checkout-btn').forEach(function(btn) {
        btn.addEventListener('click', async function(e) {
          e.stopPropagation();
          var branchName = btn.dataset.branch;
          if (confirm('Switch to branch "' + branchName + '"?')) {
            try {
              btn.disabled = true;
              btn.innerHTML = '<span class="material-symbols-rounded" style="font-size:1rem; animation:spin 0.8s linear infinite;">refresh</span>';
              await api('/boards/' + currentBoardId + '/git-checkout', {
                method: 'POST',
                body: JSON.stringify({ branchName: branchName })
              });
              toast('Checked out: ' + branchName, 'success');
              loadGitDashboard();
            } catch (err) {
              toast(err.message || 'Checkout failed', 'error');
              btn.innerHTML = '<span class="material-symbols-rounded" style="font-size: 1rem;">login</span>';
              btn.disabled = false;
            }
          }
        });
      });

      // Bind Delete click listeners
      branchesList.querySelectorAll('.delete-btn').forEach(function(btn) {
        btn.addEventListener('click', async function(e) {
          e.stopPropagation();
          var branchName = btn.dataset.branch;
          if (confirm('Are you sure you want to delete branch "' + branchName + '"? This cannot be undone.')) {
            try {
              btn.disabled = true;
              btn.innerHTML = '<span class="material-symbols-rounded" style="font-size:1rem; animation:spin 0.8s linear infinite;">refresh</span>';
              await api('/boards/' + currentBoardId + '/git-delete-branch', {
                method: 'POST',
                body: JSON.stringify({ branchName: branchName })
              });
              toast('Deleted branch: ' + branchName, 'success');
              loadGitDashboard();
            } catch (err) {
              toast(err.message || 'Delete failed', 'error');
              btn.innerHTML = '<span class="material-symbols-rounded" style="font-size: 1rem; color:var(--accent-rose);">delete</span>';
              btn.disabled = false;
            }
          }
        });
      });
    } else {
      branchesList.innerHTML = '<div class="admin-empty" style="padding:2rem"><span class="material-symbols-rounded">alt_route</span> No branches found</div>';
    }

    // Fetch dashboard tags list
    var gitDashTagsList = document.getElementById('gitDashTagsList');
    if (gitDashTagsList) {
      try {
        var tags = await api('/boards/' + currentBoardId + '/git-tags');
        if (tags && tags.length > 0) {
          gitDashTagsList.innerHTML = tags.map(function(t) {
            return '<div class="git-commit-item" style="border: 1px solid var(--border-subtle); border-radius: 6px; padding: 0.5rem 0.6rem; display:flex; flex-direction:column; gap:0.15rem; background:rgba(255,255,255,0.01);">' +
              '<div style="display:flex; justify-content:space-between; align-items:center;">' +
                '<span class="git-hash" style="background:rgba(99,102,241,0.1); color:var(--accent-indigo); padding:0.1rem 0.35rem; border-radius:4px; font-weight:700; font-size:0.75rem;">' + escapeHtml(t.name) + '</span>' +
              '</div>' +
              '<p style="margin:0; font-size:0.78rem; color:var(--text-secondary); line-height:1.3;">' + escapeHtml(t.message || 'Release version') + '</p>' +
            '</div>';
          }).join('');
        } else {
          gitDashTagsList.innerHTML = '<p style="color:var(--text-muted); font-size:0.8rem; margin:0;">No release version tags configured.</p>';
        }
      } catch (tagErr) {
        console.error('Error fetching git dashboard tags:', tagErr);
        gitDashTagsList.innerHTML = '<p style="color:var(--accent-rose); font-size:0.8rem; margin:0;">Failed to load tags.</p>';
      }
    }

  } catch (e) {
    console.error('Git dashboard error:', e);
    loadingEl.style.display = 'none';
    notConfigured.style.display = 'none';
    dashboard.style.display = 'none';
    errorState.style.display = 'block';
    document.getElementById('gitErrorMessage').textContent = e.message || 'Unable to reach the Git Agent server.';
    indicator.className = 'git-connection-indicator disconnected';
    indicator.textContent = 'Disconnected';
  }
}

function formatGitDate(dateStr) {
  if (!dateStr) return '';
  try {
    var d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    var diff = Date.now() - d.getTime();
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    if (diff < 604800000) return Math.floor(diff / 86400000) + 'd ago';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  } catch (e) { return dateStr; }
}

// Refresh Git Dashboard
var refreshGitBtn = document.getElementById('refreshGitBtn');
if (refreshGitBtn) {
  refreshGitBtn.addEventListener('click', async function() {
    refreshGitBtn.disabled = true;
    var icon = refreshGitBtn.querySelector('.material-symbols-rounded');
    if (icon) icon.style.animation = 'spin 0.8s linear infinite';
    await loadGitDashboard();
    refreshGitBtn.disabled = false;
    if (icon) icon.style.animation = '';
    toast('Git data refreshed', 'success');
  });
}

// Copy branch name from task detail
var copyBranchBtn = document.getElementById('copyBranchBtn');
if (copyBranchBtn) {
  copyBranchBtn.addEventListener('click', function() {
    var name = document.getElementById('detailGitBranch').textContent;
    if (name && navigator.clipboard) {
      navigator.clipboard.writeText(name);
      toast('Branch name copied', 'success');
    }
  });
}

// Retry Git branch creation
var retryGitBtn = document.getElementById('retryGitBranchBtn');
if (retryGitBtn) {
  retryGitBtn.addEventListener('click', async function() {
    if (!currentDetailTaskId) return;
    try {
      retryGitBtn.disabled = true;
      retryGitBtn.innerHTML = '<span class="material-symbols-rounded" style="font-size:1rem">hourglass_top</span> Creating...';
      await api('/tasks/' + currentDetailTaskId + '/create-git-branch', { method: 'POST' });
      toast('Git branch created', 'success');
      await loadTasks();
      loadDetailPanel(currentDetailTaskId);
    } catch (e) {
      toast(e.message || 'Branch creation failed', 'error');
    } finally {
      retryGitBtn.disabled = false;
      retryGitBtn.innerHTML = '<span class="material-symbols-rounded" style="font-size:1rem">refresh</span> Retry Branch Creation';
    }
  });
}

// Test Git Connection from Board Modal
var testGitBtn = document.getElementById('testGitConnectionBtn');
if (testGitBtn) {
  testGitBtn.addEventListener('click', async function() {
    var url = document.getElementById('boardGitUrl').value.trim();
    var repoPath = document.getElementById('boardRepoPath').value.trim();
    var statusEl = document.getElementById('gitConnectionStatus');
    if (!url) { statusEl.className = 'git-connection-status error'; statusEl.textContent = 'Enter a Git Server URL first'; return; }
    statusEl.className = 'git-connection-status testing';
    statusEl.textContent = 'Testing...';
    try {
      var testUrl = url.replace(/\/$/, '') + '/health';
      var response = await fetch(testUrl, { method: 'GET' });
      if (response.ok) {
        if (repoPath) {
          var repoResponse = await fetch(url.replace(/\/$/, '') + '/repo-info?repoPath=' + encodeURIComponent(repoPath));
          if (repoResponse.ok) {
            var info = await repoResponse.json();
            statusEl.className = 'git-connection-status success';
            statusEl.textContent = '\u2713 Connected — Branch: ' + (info.currentBranch || 'unknown');
          } else {
            var errData = await repoResponse.json().catch(function() { return {}; });
            statusEl.className = 'git-connection-status error';
            statusEl.textContent = '\u2717 Server ok, repo error: ' + (errData.error || 'Invalid path');
          }
        } else {
          statusEl.className = 'git-connection-status success';
          statusEl.textContent = '\u2713 Server is reachable';
        }
      } else {
        statusEl.className = 'git-connection-status error';
        statusEl.textContent = '\u2717 Server returned ' + response.status;
      }
    } catch (e) {
      statusEl.className = 'git-connection-status error';
      statusEl.textContent = '\u2717 Cannot reach server';
    }
  });
}

// Create Branch from Git Dashboard UI
var createBranchDashBtn = document.getElementById('createBranchDashBtn');
var gitCreateBranchInline = document.getElementById('gitCreateBranchInline');
var gitCancelBranchBtn = document.getElementById('gitCancelBranchBtn');
var gitSubmitBranchBtn = document.getElementById('gitSubmitBranchBtn');
var gitNewBranchInput = document.getElementById('gitNewBranchInput');

if (createBranchDashBtn && gitCreateBranchInline) {
  createBranchDashBtn.addEventListener('click', function() {
    var isHidden = gitCreateBranchInline.style.display === 'none';
    gitCreateBranchInline.style.display = isHidden ? 'block' : 'none';
    if (isHidden && gitNewBranchInput) {
      gitNewBranchInput.value = '';
      gitNewBranchInput.focus();
    }
  });
}

if (gitCancelBranchBtn && gitCreateBranchInline) {
  gitCancelBranchBtn.addEventListener('click', function() {
    gitCreateBranchInline.style.display = 'none';
    if (gitNewBranchInput) gitNewBranchInput.value = '';
  });
}

if (gitSubmitBranchBtn && gitCreateBranchInline) {
  gitSubmitBranchBtn.addEventListener('click', async function() {
    var branchName = gitNewBranchInput.value.trim();
    if (!branchName) {
      toast('Branch name cannot be empty', 'error');
      return;
    }
    try {
      gitSubmitBranchBtn.disabled = true;
      gitSubmitBranchBtn.textContent = 'Creating...';
      await api('/boards/' + currentBoardId + '/git-create-branch', {
        method: 'POST',
        body: JSON.stringify({ branchName: branchName })
      });
      toast('Branch "' + branchName + '" created successfully', 'success');
      gitCreateBranchInline.style.display = 'none';
      gitNewBranchInput.value = '';
      loadGitDashboard();
    } catch (e) {
      toast(e.message || 'Branch creation failed', 'error');
    } finally {
      gitSubmitBranchBtn.disabled = false;
      gitSubmitBranchBtn.textContent = 'Create';
    }
  });
}

/* ===== DASHBOARD CUSTOMIZATION ===== */
function initAdminCustomization() {
  var customizeBtn = document.getElementById('adminCustomizeBtn');
  var customizePanel = document.getElementById('adminCustomizePanel');
  if (!customizeBtn || !customizePanel) return;

  // Toggle Panel
  customizeBtn.onclick = function() {
    var isHidden = customizePanel.style.display === 'none';
    customizePanel.style.display = isHidden ? 'block' : 'none';
    customizeBtn.classList.toggle('active', isHidden);
  };

  // 1. Accent Theme Settings
  var accentPresets = document.querySelectorAll('.accent-preset');
  accentPresets.forEach(function(btn) {
    btn.onclick = function() {
      accentPresets.forEach(function(b) { b.classList.remove('active'); });
      btn.classList.add('active');
      var accent = btn.dataset.accent;
      
      // Clean previous classes
      document.body.classList.forEach(function(cls) {
        if (cls.startsWith('accent-theme-')) document.body.classList.remove(cls);
      });
      document.body.classList.add('accent-theme-' + accent);
      localStorage.setItem('admin-accent-theme', accent);
      toast('Theme accent updated to ' + accent, 'success');
    };
  });

  // 2. Layout Style Settings
  var layoutPresets = document.querySelectorAll('.layout-preset');
  layoutPresets.forEach(function(btn) {
    btn.onclick = function() {
      layoutPresets.forEach(function(b) { b.classList.remove('active'); });
      btn.classList.add('active');
      var layout = btn.dataset.layout;
      
      // Clean previous classes
      document.body.classList.forEach(function(cls) {
        if (cls.startsWith('layout-theme-')) document.body.classList.remove(cls);
      });
      document.body.classList.add('layout-theme-' + layout);
      localStorage.setItem('admin-layout-theme', layout);
      toast('Layout style updated to ' + btn.textContent, 'success');
    };
  });

  // 3. Widget Visibility Toggles
  var widgetsMap = {
    toggleWidgetApprovals: 'widgetPendingApprovals',
    toggleWidgetVerification: 'widgetPendingVerification',
    toggleWidgetOverdue: 'widgetOverdueTasks',
    toggleWidgetCompletions: 'widgetTodayCompletions',
    toggleWidgetScore: 'widgetTeamScore'
  };
  Object.keys(widgetsMap).forEach(function(id) {
    var cb = document.getElementById(id);
    if (!cb) return;
    cb.onchange = function() {
      var widgetEl = document.getElementById(widgetsMap[id]);
      if (widgetEl) {
        widgetEl.style.display = cb.checked ? 'block' : 'none';
        localStorage.setItem(id, cb.checked ? 'visible' : 'hidden');
      }
    };
  });

  // 4. Density Settings
  var densityPresets = document.querySelectorAll('.density-preset');
  densityPresets.forEach(function(btn) {
    btn.onclick = function() {
      densityPresets.forEach(function(b) { b.classList.remove('active'); });
      btn.classList.add('active');
      var density = btn.dataset.density;
      if (density === 'compact') {
        document.body.classList.add('density-compact');
      } else {
        document.body.classList.remove('density-compact');
      }
      localStorage.setItem('admin-density', density);
      toast('Density set to ' + density, 'success');
    };
  });

  // Load Persisted Settings
  var savedAccent = localStorage.getItem('admin-accent-theme');
  if (savedAccent) {
    var abtn = document.querySelector('.accent-preset[data-accent="' + savedAccent + '"]');
    if (abtn) {
      accentPresets.forEach(function(b) { b.classList.remove('active'); });
      abtn.classList.add('active');
      document.body.classList.add('accent-theme-' + savedAccent);
    }
  }
  var savedLayout = localStorage.getItem('admin-layout-theme');
  if (savedLayout) {
    var lbtn = document.querySelector('.layout-preset[data-layout="' + savedLayout + '"]');
    if (lbtn) {
      layoutPresets.forEach(function(b) { b.classList.remove('active'); });
      lbtn.classList.add('active');
      document.body.classList.add('layout-theme-' + savedLayout);
    }
  }
  var savedDensity = localStorage.getItem('admin-density');
  if (savedDensity) {
    var dbtn = document.querySelector('.density-preset[data-density="' + savedDensity + '"]');
    if (dbtn) {
      densityPresets.forEach(function(b) { b.classList.remove('active'); });
      dbtn.classList.add('active');
      if (savedDensity === 'compact') document.body.classList.add('density-compact');
    }
  }
  Object.keys(widgetsMap).forEach(function(id) {
    var savedState = localStorage.getItem(id);
    var cb = document.getElementById(id);
    if (savedState && cb) {
      cb.checked = savedState === 'visible';
      var widgetEl = document.getElementById(widgetsMap[id]);
      if (widgetEl) widgetEl.style.display = cb.checked ? 'block' : 'none';
    }
  });
}

/* ===== TEAM DIRECTORY & USER REPORT ===== */
async function loadTeamDirectory() {
  try {
    var grid = document.getElementById('teamDirectoryGrid');
    if (!grid) return;
    if (!users || !users.length) {
      grid.innerHTML = '<div class="admin-empty">No team members loaded</div>';
      return;
    }
    grid.innerHTML = users.map(function(u) {
      var initial = (u.display_name || u.username || '?').charAt(0).toUpperCase();
      return '<div class="team-card" onclick="openUserReport(' + u.id + ')">' +
        '<div class="ur-user-avatar" style="width: 38px; height: 38px; border-radius: 50%; font-size: 1rem; font-weight: 700; color: #fff; background: var(--gradient-brand); display: flex; align-items: center; justify-content: center; box-shadow: 0 0 10px rgba(var(--accent-indigo-rgb),0.2);">' + initial + '</div>' +
        '<div style="flex: 1; min-width: 0;">' +
          '<div style="font-size: 0.85rem; font-weight: 700; color: var(--text-primary); text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">' + escapeHtml(u.display_name) + '</div>' +
          '<div style="font-size: 0.7rem; color: var(--text-muted); text-transform: uppercase; font-weight: 600; margin-top: 0.1rem; letter-spacing: 0.04em;">' + (u.role || 'member') + '</div>' +
        '</div>' +
        '<span class="material-symbols-rounded" style="color: var(--accent-indigo); font-size: 1.15rem; transition: transform 0.2s ease;">analytics</span>' +
      '</div>';
    }).join('');
  } catch(e) { console.error('Team directory load error:', e); }
}

window.openUserReport = async function(userId) {
  try {
    var overlay = document.getElementById('userReportOverlay');
    var panel = document.getElementById('userReportPanel');
    var body = document.getElementById('userReportBody');
    if (!overlay || !panel || !body) return;

    body.innerHTML = '<div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; padding: 2rem; color: var(--text-muted);"><span class="material-symbols-rounded" style="font-size: 2.5rem; margin-bottom: 0.75rem; animation: float 3s infinite;">hourglass_empty</span> Loading detailed report...</div>';
    
    overlay.classList.add('open');
    panel.classList.add('open');

    var data = await api('/performance/user/' + userId);
    var u = data.user;
    var sc = data.score_card;
    var tasks = data.tasks;

    var initial = (u.display_name || u.username || '?').charAt(0).toUpperCase();

    var profileHtml = '<div class="ur-user-profile">' +
      '<div class="ur-user-avatar">' + initial + '</div>' +
      '<div class="ur-user-info">' +
        '<h3>' + escapeHtml(u.display_name) + '</h3>' +
        '<span class="user-role-badge role-' + (u.role || 'member') + '">' + (u.role || 'member') + '</span>' +
      '</div>' +
    '</div>';

    var statsHtml = '<div class="ur-scorecard">' +
      '<div class="ur-stat">' +
        '<div class="ur-stat-value">' + (sc.tasks_completed || 0) + '</div>' +
        '<div class="ur-stat-label">Tasks Done</div>' +
      '</div>' +
      '<div class="ur-stat">' +
        '<div class="ur-stat-value">' + (sc.on_time_rate || 0) + '%</div>' +
        '<div class="ur-stat-label">On-Time Rate</div>' +
      '</div>' +
      '<div class="ur-stat">' +
        '<div class="ur-stat-value">' + (sc.avg_turnaround_days || 0) + 'd</div>' +
        '<div class="ur-stat-label">Avg Turnaround</div>' +
      '</div>' +
    '</div>';

    var taskListHtml = '<div class="ur-task-list-header"><span class="material-symbols-rounded" style="font-size: 1.1rem; color: var(--accent-indigo)">task</span> Completed Tasks</div>';
    if (!tasks || !tasks.length) {
      taskListHtml += '<div class="admin-empty"><span class="material-symbols-rounded">checklist</span>No completed tasks found</div>';
    } else {
      taskListHtml += '<div class="ur-task-list">' + tasks.map(function(t) {
        var priorityCls = 'priority-' + (t.priority || 'medium');
        return '<div class="ur-task">' +
          '<div class="ur-task-left">' +
            '<div class="ur-task-priority-dot ' + priorityCls + '"></div>' +
            '<div class="ur-task-title">' + escapeHtml(t.title) + '</div>' +
            '<div class="ur-task-board-badge">' + escapeHtml(t.board_name || 'Personal Board') + '</div>' +
          '</div>' +
          '<div class="ur-task-right">' +
            '<span style="font-size: 0.72rem; color: var(--text-muted); margin-right: 0.4rem;">' + (t.time_to_complete_days || 0) + 'd</span>' +
            '<span class="ur-task-status-badge" style="background: rgba(16, 185, 129, 0.12); color: var(--accent-emerald); border: 1px solid rgba(16, 185, 129, 0.25);">Done</span>' +
          '</div>' +
        '</div>';
      }).join('') + '</div>';
    }

    body.innerHTML = profileHtml + statsHtml + taskListHtml;
  } catch(e) {
    console.error('Error loading user report:', e);
    document.getElementById('userReportBody').innerHTML = '<div class="admin-empty" style="color: var(--accent-rose)"><span class="material-symbols-rounded">error_outline</span>Failed to load report data: ' + escapeHtml(e.message) + '</div>';
  }
};

window.closeUserReport = function() {
  var overlay = document.getElementById('userReportOverlay');
  var panel = document.getElementById('userReportPanel');
  if (overlay) overlay.classList.remove('open');
  if (panel) panel.classList.remove('open');
};

var closeReportBtn = document.getElementById('closeUserReport');
if (closeReportBtn) closeReportBtn.onclick = closeUserReport;
var reportOverlay = document.getElementById('userReportOverlay');
if (reportOverlay) reportOverlay.onclick = closeUserReport;

/* ===== PROJECTS DASHBOARD ===== */
let currentProjectsList = [];
async function loadProjectsDashboard() {
  try {
    currentProjectsList = await api('/boards');
    
    // Renders Stats
    var totalProjects = currentProjectsList.length;
    var avgProgress = 0;
    var delayedCount = 0;
    var totalProgressSum = 0;

    // Filter by division & search if specified
    var divFilter = document.getElementById('projectDivisionFilter').value;
    var searchVal = document.getElementById('projectSearchInput').value.trim().toLowerCase();

    var filtered = currentProjectsList.filter(function(b) {
      if (divFilter && b.division !== divFilter) return false;
      if (searchVal && !b.name.toLowerCase().includes(searchVal) && !b.description.toLowerCase().includes(searchVal)) return false;
      return true;
    });

    currentProjectsList.forEach(function(b) {
      var pct = b.task_count > 0 ? Math.round(((b.done_count || 0) / b.task_count) * 100) : 0;
      totalProgressSum += pct;
      if (b.extended_end_date || b.delay_reason) {
        delayedCount++;
      }
    });

    avgProgress = totalProjects > 0 ? Math.round(totalProgressSum / totalProjects) : 0;

    document.getElementById('statsTotalProjects').textContent = totalProjects;
    document.getElementById('statsAvgProgress').textContent = avgProgress + '%';
    document.getElementById('statsDelayedProjects').textContent = delayedCount;

    var grid = document.getElementById('projectsGrid');
    if (!grid) return;
    if (filtered.length === 0) {
      grid.innerHTML = '<div class="admin-empty" style="grid-column:1/-1"><span class="material-symbols-rounded">folder_off</span><h3>No Projects Found</h3><p>Create a new project to get started.</p></div>';
      return;
    }

    grid.innerHTML = filtered.map(function(b) {
      var pct = b.task_count > 0 ? Math.round(((b.done_count || 0) / b.task_count) * 100) : 0;
      
      // Delay status
      var delayBadge = '';
      var cardClass = '';
      if (b.extended_end_date && b.delay_reason) {
        cardClass = 'delayed';
        var reasonLabel = b.delay_reason === 'developer_delay' ? 'Developer Delay' : 'Non-Developer Delay';
        delayBadge = '<span class="project-delay-badge ' + b.delay_reason + '"><span class="material-symbols-rounded">warning</span> ' + reasonLabel + ' (Ext: ' + b.extended_end_date + ')</span>';
      }

      // Git status indicator
      var gitIndicator = b.git_server_url ? '<span class="project-git-active" title="Git Integration Active"><span class="material-symbols-rounded">code</span> Connected</span>' : '<span class="project-git-inactive">Disconnected</span>';

      // Owners/People
      var ownerHtml = '<div class="project-owners-avatars">';
      if (b.created_by_name) {
        ownerHtml += '<span class="mini-avatar" title="Primary Owner: ' + escapeHtml(b.created_by_name) + '">' + b.created_by_name.charAt(0) + '</span>';
      }
      if (b.secondary_owner_name) {
        ownerHtml += '<span class="mini-avatar secondary" title="Secondary Owner: ' + escapeHtml(b.secondary_owner_name) + '" style="border-style: dashed; border-color: var(--accent-indigo);">' + b.secondary_owner_name.charAt(0) + '</span>';
      }
      ownerHtml += '</div>';

      var divBadge = b.division ? '<span class="project-division-tag ' + b.division + '">' + b.division.toUpperCase() + '</span>' : '';

      return '<div class="project-card ' + cardClass + '" data-id="' + b.id + '" onclick="viewProjectProgress(event, ' + b.id + ')" style="cursor:pointer;">' +
        '<div class="project-card-header">' +
          '<div style="display:flex; flex-direction:column; gap:0.25rem;">' +
            '<h3>' + escapeHtml(b.name) + '</h3>' +
            '<div style="display:flex; gap:0.5rem; align-items:center;">' + divBadge + gitIndicator + '</div>' +
          '</div>' +
          ownerHtml +
        '</div>' +
        '<p class="project-card-desc">' + escapeHtml(b.description || 'No description.') + '</p>' +
        delayBadge +
        '<div class="project-card-progress">' +
          '<div class="project-progress-bar-wrap"><div class="project-progress-bar-fill" style="width: ' + pct + '%"></div></div>' +
          '<div class="project-progress-text"><span>' + pct + '% Complete</span><span>' + (b.done_count || 0) + '/' + (b.task_count || 0) + ' Tasks</span></div>' +
        '</div>' +
        '<div class="project-card-actions">' +
          '<button class="btn btn-primary btn-sm" onclick="openProject(' + b.id + ')"><span class="material-symbols-rounded">view_kanban</span> Open Board</button>' +
          '<button class="btn btn-secondary btn-sm" onclick="viewProjectTimeline(' + b.id + ')"><span class="material-symbols-rounded">timeline</span> Timeline</button>' +
          (currentUser.role === 'admin' || b.created_by === currentUser.id ? '<button class="btn btn-secondary btn-sm" onclick="editProjectSettings(' + b.id + ')"><span class="material-symbols-rounded">settings</span></button>' : '') +
        '</div>' +
      '</div>';
    }).join('');
  } catch (e) {
    toast(e.message, 'error');
  }
}
window.openProject = async function(boardId) {
  await switchBoard(boardId);
  navButtons.forEach(function(b) { b.classList.remove('active'); });
  document.getElementById('navBoard').classList.add('active');
  Object.values(views).forEach(function(v) { document.getElementById(v).classList.remove('active'); });
  document.getElementById('boardView').classList.add('active');
  currentView = 'board';
  startPolling();
};
window.viewProjectTimeline = function(boardId) {
  var modal = document.getElementById('timelineModal');
  if (modal) modal.style.display = 'flex';
  renderGanttChart('popupTimelineChart', boardId);
};
window.editProjectSettings = function(boardId) {
  openBoardModal(boardId);
};

window.viewProjectProgress = function(event, boardId) {
  if (event.target.closest('.project-card-actions')) return;
  showView('projectDetail', boardId);
};

window.backToProjects = function() {
  showView('projects');
};

async function loadProjectDetail(boardId) {
  try {
    var b = boards.find(function(x) { return x.id === boardId; });
    if (!b) return;
    
    document.getElementById('pdName').textContent = b.name + ' — Progress & Releases';
    document.getElementById('pdTitle').textContent = b.name;
    document.getElementById('pdDescription').textContent = b.description || 'No description.';
    
    var divBadge = document.getElementById('pdDivision');
    if (b.division) {
      divBadge.className = 'project-division-tag ' + b.division;
      divBadge.textContent = b.division.toUpperCase();
      divBadge.style.display = 'inline-block';
    } else {
      divBadge.style.display = 'none';
    }
    
    document.getElementById('pdStart').textContent = b.planned_start_date ? new Date(b.planned_start_date).toLocaleDateString() : '—';
    document.getElementById('pdEnd').textContent = b.planned_end_date ? new Date(b.planned_end_date).toLocaleDateString() : '—';
    
    var extRow = document.getElementById('pdExtendedRow');
    if (b.extended_end_date) {
      document.getElementById('pdExtended').textContent = new Date(b.extended_end_date).toLocaleDateString();
      extRow.style.display = 'flex';
    } else {
      extRow.style.display = 'none';
    }
    
    var delayRow = document.getElementById('pdDelayRow');
    if (b.delay_reason) {
      var reasonBadge = document.getElementById('pdDelayReason');
      reasonBadge.className = 'project-delay-badge ' + b.delay_reason;
      reasonBadge.textContent = b.delay_reason === 'developer_delay' ? 'Developer Delay' : 'Non-Developer Delay';
      delayRow.style.display = 'flex';
    } else {
      delayRow.style.display = 'none';
    }
    
    document.getElementById('pdType').textContent = b.type || '—';
    
    document.getElementById('pdOpenBoardBtn').onclick = function() {
      openProject(boardId);
    };
    
    var tasks = await api('/tasks?board_id=' + boardId);
    var todo = 0, progress = 0, done = 0, overdue = 0;
    
    var today = new Date();
    tasks.forEach(function(t) {
      if (t.status === 'done') {
        done++;
      } else {
        if (t.status === 'todo') todo++;
        else if (t.status === 'in_progress') progress++;
        
        if (t.due_date) {
          var due = new Date(t.due_date);
          if (due < today) overdue++;
        }
      }
    });
    
    document.getElementById('pdTodoCount').textContent = todo;
    document.getElementById('pdProgressCount').textContent = progress;
    document.getElementById('pdDoneCount').textContent = done;
    document.getElementById('pdOverdueCount').textContent = overdue;
    
    var total = tasks.length;
    var pct = total > 0 ? Math.round((done / total) * 100) : 0;
    document.getElementById('pdProgressPercent').textContent = pct + '%';
    
    var circle = document.getElementById('pdProgressCircle');
    if (circle) {
      var offset = 439.82 - (439.82 * pct / 100);
      circle.style.strokeDashoffset = offset;
    }
    
    var gitStatusSpan = document.getElementById('pdGitStatus');
    var tagsListEl = document.getElementById('pdTagsList');
    
    if (b.git_server_url && b.repo_path) {
      gitStatusSpan.textContent = 'Git Connected';
      gitStatusSpan.style.color = 'var(--accent-emerald)';
      
      tagsListEl.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem">Loading releases...</p>';
      
      var tags = await api('/boards/' + boardId + '/git-tags');
      if (tags && tags.length > 0) {
        tagsListEl.innerHTML = tags.map(function(t) {
          return '<div class="git-commit-item" style="border: 1px solid var(--border-subtle); border-radius: 8px; padding: 0.75rem; display:flex; flex-direction:column; gap:0.25rem;">' +
            '<div style="display:flex; justify-content:space-between; align-items:center;">' +
              '<span class="git-hash" style="background:rgba(99,102,241,0.1); color:var(--accent-indigo); padding:0.15rem 0.4rem; border-radius:4px; font-weight:700; font-size:0.8rem;">' + escapeHtml(t.name) + '</span>' +
            '</div>' +
            '<p style="margin:0; font-size:0.85rem; color:var(--text-secondary);">' + escapeHtml(t.message || 'Release tag') + '</p>' +
          '</div>';
        }).join('');
      } else {
        tagsListEl.innerHTML = '<p style="color:var(--text-muted); font-size:0.9rem; margin:0;">No release version tags found in the repository.</p>';
      }
    } else {
      gitStatusSpan.textContent = 'Git Inactive';
      gitStatusSpan.style.color = 'var(--text-muted)';
      tagsListEl.innerHTML = '<p style="color:var(--text-muted); font-size:0.9rem; margin:0;">No git repository configuration found for this project.</p>';
    }

    // Render Task Gantt Chart timeline
    var chartEl = document.getElementById('pdTaskTimelineChart');
    if (chartEl && typeof echarts !== 'undefined') {
      var existing = echarts.getInstanceByDom(chartEl);
      if (existing) existing.dispose();

      function parseDateSafe(str) {
        if (!str) return null;
        var t = new Date(String(str).replace(' ', 'T'));
        return isNaN(t.getTime()) ? null : t;
      }
      
      // Filter tasks with dates
      var validTasks = tasks.filter(function(t) {
        var s = parseDateSafe(t.start_date) || parseDateSafe(t.created_at);
        var e = parseDateSafe(t.due_date);
        return s && e && s.getTime() < e.getTime();
      });

      if (validTasks.length > 0) {
        document.getElementById('pdTaskTimelinePanel').style.display = 'block';

        var tCats = [], tSd = [];
        validTasks.forEach(function(t, idx) {
          var s = parseDateSafe(t.start_date) || parseDateSafe(t.created_at);
          var e = parseDateSafe(t.due_date);
          tCats.push(t.title);

          var pc = { low: '#10b981', medium: '#f59e0b', high: '#f97316', critical: '#f43f5e' };
          var color = pc[t.priority] || '#6366f1';

          tSd.push({
            name: t.title,
            value: [idx, s.getTime(), e.getTime(), t.status || 'todo'],
            itemStyle: { color: color }
          });
        });

        var tMinTimes = tSd.map(function(item) { return item.value[1]; });
        var tMaxTimes = tSd.map(function(item) { return item.value[2]; });
        var tMinTs = Math.min.apply(null, tMinTimes);
        var tMaxTs = Math.max.apply(null, tMaxTimes);

        var txMin = tMinTs - 86400000 * 2;
        var txMax = tMaxTs + 86400000 * 2;

        var tChart = echarts.init(chartEl, 'dark');
        tChart.setOption({
          backgroundColor: 'transparent',
          tooltip: {
            trigger: 'item',
            formatter: function(p) {
              var v = p.data;
              return '<div style="font-family:\'DM Sans\',sans-serif;padding:0.4rem;line-height:1.6">' +
                '<b style="color:#fff;font-size:0.85rem">' + escapeHtml(v.name) + '</b><br/>' +
                '<span style="color:#94a3b8">Status:</span> ' + escapeHtml(v.value[3].toUpperCase()) + '<br/>' +
                '<span style="color:#94a3b8">Duration:</span> ' + new Date(v.value[1]).toLocaleDateString() + ' – ' + new Date(v.value[2]).toLocaleDateString() +
                '</div>';
            },
            backgroundColor: 'rgba(15, 23, 42, 0.85)',
            borderColor: 'rgba(255,255,255,0.08)',
            borderWidth: 1,
            textStyle: { color: '#e2e8f0' }
          },
          grid: { left: 120, right: 30, top: '8%', bottom: '12%', containLabel: true },
          xAxis: {
            type: 'time',
            min: txMin,
            max: txMax,
            axisLabel: {
              color: '#94a3b8',
              fontSize: 10,
              fontFamily: 'Sora, sans-serif',
              hideOverlap: true,
              formatter: function(value) {
                var date = new Date(value);
                return (date.getMonth() + 1) + '/' + date.getDate();
              }
            },
            axisLine:  { lineStyle: { color: 'rgba(255,255,255,0.05)' } },
            splitLine: { show: true, lineStyle: { color: 'rgba(255,255,255,0.025)', type: 'dashed' } }
          },
          yAxis: {
            type: 'category',
            data: tCats,
            axisLabel: { color: '#94a3b8', fontSize: 10, fontFamily: 'Sora, sans-serif' },
            axisLine:  { lineStyle: { color: 'rgba(255,255,255,0.05)' } },
            splitLine: { show: true, lineStyle: { color: 'rgba(255,255,255,0.02)', type: 'solid' } }
          },
          series: [{
            type: 'custom',
            renderItem: function(params, apiRef) {
              var categoryIndex = apiRef.value(0);
              var start = apiRef.coord([apiRef.value(1), categoryIndex]);
              var end = apiRef.coord([apiRef.value(2), categoryIndex]);
              var height = 14;

              var rectShape = echarts.graphic.clipRectByRect({
                x: start[0],
                y: start[1] - height / 2,
                width: Math.max(end[0] - start[0], 6),
                height: height
              }, {
                x: params.coordSys.x,
                y: params.coordSys.y,
                width: params.coordSys.width,
                height: params.coordSys.height
              });

              return rectShape && {
                type: 'rect',
                shape: rectShape,
                style: apiRef.style()
              };
            },
            encode: { x: [1, 2], y: 0 },
            data: tSd
          }]
        });

        window.addEventListener('resize', function() { tChart.resize(); });
        setTimeout(function() { tChart.resize(); }, 150);
      } else {
        document.getElementById('pdTaskTimelinePanel').style.display = 'none';
      }
    }
  } catch (err) {
    console.error('Error loading project detail:', err);
  }
}

document.getElementById('createProjectBtn').onclick = function() {
  openBoardModal();
};
document.getElementById('projectDivisionFilter').onchange = loadProjectsDashboard;
document.getElementById('projectSearchInput').oninput = function() {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(loadProjectsDashboard, 300);
};

/* ===== DYNAMIC CALENDAR ===== */
let calendarDate = new Date();
async function loadCalendar() {
  var grid = document.getElementById('calendarDaysGrid');
  var header = document.getElementById('calendarMonthYear');
  if (!grid || !header) return;

  var currentYear = calendarDate.getFullYear();
  var currentMonth = calendarDate.getMonth();

  var monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  header.textContent = monthNames[currentMonth] + " " + currentYear;

  var firstDayIndex = new Date(currentYear, currentMonth, 1).getDay();
  var totalDays = new Date(currentYear, currentMonth + 1, 0).getDate();
  var prevTotalDays = new Date(currentYear, currentMonth, 0).getDate();

  var startStr = new Date(currentYear, currentMonth - 1, 20).toISOString().split('T')[0];
  var endStr = new Date(currentYear, currentMonth + 1, 10).toISOString().split('T')[0];

  grid.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:2rem; color:var(--text-color-subtle);"><span class="material-symbols-rounded spin" style="font-size:2rem;">autorenew</span><br>Loading calendar events...</div>';

  try {
    var userVal = document.getElementById('calendarUserFilter')?.value || '';
    var data = await api('/calendar?start=' + startStr + '&end=' + endStr + '&userId=' + userVal);
    var tasksList = data.tasks || [];
    var boardsList = data.boards || [];

    var userFilter = document.getElementById('calendarUserFilter');
    if (userFilter) {
      var prevVal = userFilter.value;
      var allowedUsers = data.allowedUsers || [];
      if (allowedUsers.length > 1) {
        userFilter.style.display = 'inline-block';
        userFilter.innerHTML = '<option value="">All Users</option>' + allowedUsers.map(function(u) {
          return '<option value="' + u.id + '">' + escapeHtml(u.display_name) + '</option>';
        }).join('');
        // Attempt to restore value
        userFilter.value = prevVal;
      } else {
        userFilter.style.display = 'none';
      }
    }

    var divFilter = document.getElementById('calendarDivisionFilter').value;
    if (divFilter) {
      tasksList = tasksList.filter(t => t.division === divFilter);
      boardsList = boardsList.filter(b => b.division === divFilter);
    }

    grid.innerHTML = '';

    // Prev month padding days
    for (var i = firstDayIndex - 1; i >= 0; i--) {
      var dayNum = prevTotalDays - i;
      grid.appendChild(createCalendarDayCell(dayNum, currentYear, currentMonth - 1, true, tasksList, boardsList));
    }

    // Current month days
    var today = new Date();
    for (var d = 1; d <= totalDays; d++) {
      var isToday = d === today.getDate() && currentMonth === today.getMonth() && currentYear === today.getFullYear();
      grid.appendChild(createCalendarDayCell(d, currentYear, currentMonth, false, tasksList, boardsList, isToday));
    }

    // Next month padding days
    var remainingCells = 42 - (firstDayIndex + totalDays);
    for (var n = 1; n <= remainingCells; n++) {
      grid.appendChild(createCalendarDayCell(n, currentYear, currentMonth + 1, true, tasksList, boardsList));
    }
  } catch (err) {
    grid.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:2rem; color:var(--accent-rose);"><span class="material-symbols-rounded">error_outline</span><br>' + escapeHtml(err.message) + '</div>';
  }
}

function createCalendarDayCell(day, year, month, isPadding, tasksList, boardsList, isToday) {
  var dateStr = year + '-' + String(month + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  var cell = document.createElement('div');
  cell.className = 'calendar-day-cell' + (isPadding ? ' padding-day' : '') + (isToday ? ' today' : '');
  cell.style.background = 'var(--bg-card)';
  cell.style.border = '1px solid var(--border-subtle)';
  cell.style.padding = '0.5rem';
  cell.style.minHeight = '120px';
  cell.style.display = 'flex';
  cell.style.flexDirection = 'column';
  cell.style.gap = '0.35rem';
  cell.style.overflow = 'hidden';

  // Day number label
  var label = document.createElement('div');
  label.className = 'day-number';
  label.style.fontWeight = '700';
  label.style.fontSize = '0.85rem';
  label.style.color = isToday ? 'var(--accent-indigo)' : 'var(--text-color)';
  label.textContent = day;
  cell.appendChild(label);

  // Render project ranges spanning this day
  var activeProjects = boardsList.filter(function(b) {
    var start = b.planned_start_date;
    var end = b.extended_end_date || b.planned_end_date;
    return start && end && dateStr >= start && dateStr <= end;
  });

  activeProjects.forEach(function(b) {
    var pEl = document.createElement('div');
    pEl.className = 'calendar-project-bar ' + (b.division || 'erp');
    pEl.style.fontSize = '0.65rem';
    pEl.style.padding = '0.15rem 0.35rem';
    pEl.style.borderRadius = '4px';
    pEl.style.whiteSpace = 'nowrap';
    pEl.style.overflow = 'hidden';
    pEl.style.textOverflow = 'ellipsis';
    pEl.style.cursor = 'pointer';
    pEl.style.background = 'rgba(var(--accent-indigo-rgb), 0.15)';
    pEl.style.color = 'var(--accent-indigo)';
    pEl.style.borderLeft = '3px solid var(--accent-indigo)';
    
    if (b.division === 'erp') { pEl.style.background = 'rgba(var(--accent-indigo-rgb), 0.1)'; pEl.style.color = 'var(--accent-indigo)'; pEl.style.borderLeftColor = 'var(--accent-indigo)'; }
    if (b.division === 'infrastructure') { pEl.style.background = 'rgba(245, 158, 11, 0.1)'; pEl.style.color = 'var(--accent-amber)'; pEl.style.borderLeftColor = 'var(--accent-amber)'; }
    if (b.division === 'application') { pEl.style.background = 'rgba(16, 185, 129, 0.1)'; pEl.style.color = 'var(--accent-emerald)'; pEl.style.borderLeftColor = 'var(--accent-emerald)'; }
    if (b.division === 'ai') { pEl.style.background = 'rgba(236, 72, 153, 0.1)'; pEl.style.color = 'var(--accent-rose)'; pEl.style.borderLeftColor = 'var(--accent-rose)'; }
    
    pEl.textContent = '📁 ' + b.name;
    pEl.onclick = function(e) {
      e.stopPropagation();
      openProject(b.id);
    };
    cell.appendChild(pEl);
  });

  // Render tasks due on this day
  var dueTasks = tasksList.filter(t => t.due_date === dateStr);
  dueTasks.forEach(function(t) {
    var tEl = document.createElement('div');
    tEl.className = 'calendar-task-item';
    tEl.style.fontSize = '0.72rem';
    tEl.style.cursor = 'pointer';
    tEl.style.padding = '0.1rem 0.25rem';
    tEl.style.borderRadius = '4px';
    tEl.style.whiteSpace = 'nowrap';
    tEl.style.overflow = 'hidden';
    tEl.style.textOverflow = 'ellipsis';
    tEl.style.background = t.status === 'done' ? 'rgba(var(--accent-emerald-rgb), 0.1)' : 'rgba(255,255,255,0.03)';
    tEl.style.color = t.status === 'done' ? 'var(--accent-emerald)' : 'var(--text-color)';
    tEl.style.display = 'flex';
    tEl.style.alignItems = 'center';
    tEl.style.gap = '0.25rem';

    var dot = document.createElement('span');
    dot.style.display = 'inline-block';
    dot.style.width = '6px';
    dot.style.height = '6px';
    dot.style.borderRadius = '50%';
    
    if (t.priority === 'critical') dot.style.background = 'var(--accent-rose)';
    else if (t.priority === 'high') dot.style.background = 'var(--accent-amber)';
    else if (t.priority === 'medium') dot.style.background = 'var(--accent-indigo)';
    else dot.style.background = 'var(--accent-emerald)';

    tEl.appendChild(dot);
    
    var titleText = document.createTextNode(t.title);
    tEl.appendChild(titleText);

    tEl.onclick = function(e) {
      e.stopPropagation();
      openDetailPanel(t.id);
    };
    cell.appendChild(tEl);
  });

  return cell;
}

document.getElementById('calendarPrevBtn').onclick = function() {
  calendarDate.setMonth(calendarDate.getMonth() - 1);
  loadCalendar();
};
document.getElementById('calendarNextBtn').onclick = function() {
  calendarDate.setMonth(calendarDate.getMonth() + 1);
  loadCalendar();
};
document.getElementById('calendarTodayBtn').onclick = function() {
  calendarDate = new Date();
  loadCalendar();
};
document.getElementById('calendarDivisionFilter').onchange = loadCalendar;
document.getElementById('calendarUserFilter').onchange = loadCalendar;

/* ===== DIVISION REVIEWERS ===== */
async function loadDivisionReviewers() {
  try {
    var reviewers = await api('/boards/divisions/reviewers');
    var groups = { erp: [], infrastructure: [], application: [], ai: [] };
    reviewers.forEach(r => {
      if (groups[r.division]) groups[r.division].push(r);
    });

    document.querySelectorAll('.division-card').forEach(function(card) {
      var select = card.querySelector('.reviewer-user-select');
      if (select) {
        select.innerHTML = '<option value="">Select Reviewer...</option>' + users.map(function(u) {
          return '<option value="' + u.id + '">' + escapeHtml(u.display_name) + '</option>';
        }).join('');
      }
      
      var div = card.dataset.div;
      var listEl = card.querySelector('.assigned-reviewers-list');
      var list = groups[div] || [];
      if (list.length === 0) {
        listEl.innerHTML = '<span style="color:var(--text-muted)">No reviewers assigned</span>';
      } else {
        listEl.innerHTML = list.map(function(r) {
          return '<div style="display:flex; justify-content:space-between; align-items:center; padding:0.25rem 0; border-bottom:1px solid rgba(255,255,255,0.03);">' +
            '<span>👤 ' + escapeHtml(r.display_name) + '</span>' +
            (currentUser.role === 'admin' ? '<button type="button" class="btn-clear" onclick="removeDivisionReviewer(\'' + r.division + '\', ' + r.user_id + ')" style="color:var(--accent-rose); border:none; background:none; cursor:pointer;"><span class="material-symbols-rounded" style="font-size:0.9rem">delete</span></button>' : '') +
            '</div>';
        }).join('');
      }
    });
  } catch (e) {
    console.error('Error loading reviewers:', e);
  }
}

window.removeDivisionReviewer = async function(division, userId) {
  if (confirm('Remove this reviewer from division?')) {
    try {
      await api('/boards/divisions/reviewers?division=' + division + '&user_id=' + userId, { method: 'DELETE' });
      toast('Reviewer removed');
      loadDivisionReviewers();
    } catch (e) {
      toast(e.message, 'error');
    }
  }
};

document.querySelectorAll('.add-reviewer-btn').forEach(function(btn) {
  btn.onclick = async function() {
    var div = btn.dataset.div;
    var card = btn.closest('.division-card');
    var select = card.querySelector('.reviewer-user-select');
    var userId = select.value;
    if (!userId) {
      toast('Please select a user', 'error');
      return;
    }
    try {
      await api('/boards/divisions/reviewers', {
        method: 'POST',
        body: JSON.stringify({ division: div, user_id: parseInt(userId) })
      });
      toast('Reviewer added');
      loadDivisionReviewers();
      select.value = '';
    } catch (e) {
      toast(e.message, 'error');
    }
  };
});

/* ===== MONTHLY PERFORMANCE REPORTS ===== */
async function loadMonthlyReports() {
  try {
    var reports = await api('/reports/monthly/list');
    var list = document.getElementById('monthlyReportsList');
    if (!list) return;

    if (reports.length === 0) {
      list.innerHTML = '<p style="color:var(--text-color-subtle); text-align:center; padding:1rem;">No monthly reports compiled yet.</p>';
      return;
    }

    list.innerHTML = reports.map(function(r) {
      var isReviewed = r.status === 'reviewed';
      var badge = isReviewed
        ? '<span class="status-badge status-done" style="font-size:0.7rem; padding:0.1rem 0.4rem;">✓ Reviewed</span>'
        : '<span class="status-badge status-progress" style="font-size:0.7rem; padding:0.1rem 0.4rem;">⏳ Pending Review</span>';
      
      return '<div class="monthly-report-item" style="display:flex; justify-content:space-between; align-items:center; padding:0.75rem; border-bottom:1px solid var(--border-subtle); background:rgba(255,255,255,0.01); border-radius:6px; margin-bottom:0.5rem;">' +
        '<div>' +
          '<div style="font-weight:600; font-size:0.9rem;">' + escapeHtml(r.user_name) + ' (' + r.month + ')</div>' +
          '<div style="font-size:0.75rem; color:var(--text-color-subtle); margin-top:0.2rem;">Generated on ' + r.created_at.split(' ')[0] + '</div>' +
        '</div>' +
        '<div style="display:flex; gap:0.75rem; align-items:center;">' +
          badge +
          '<button class="btn btn-secondary btn-sm" onclick="openMonthlyReviewDetail(' + r.id + ')">View Details</button>' +
        '</div>' +
      '</div>';
    }).join('');
  } catch (e) {
    console.error('Error loading monthly reports:', e);
  }
}

let currentReviewReport = null;
window.openMonthlyReviewDetail = async function(reportId) {
  try {
    var reports = await api('/reports/monthly/list');
    currentReviewReport = reports.find(r => r.id === reportId);
    if (!currentReviewReport) return;

    document.getElementById('reviewReportId').value = reportId;
    document.getElementById('reviewReportComments').value = currentReviewReport.review_comments || '';
    
    // Render basic markdown into HTML
    var rawMd = currentReviewReport.content || '';
    var html = rawMd
      .replace(/^# (.*$)/gim, '<h1>$1</h1>')
      .replace(/^## (.*$)/gim, '<h2>$1</h2>')
      .replace(/^### (.*$)/gim, '<h3>$1</h3>')
      .replace(/^\> (.*$)/gim, '<blockquote>$1</blockquote>')
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>')
      .replace(/\|/g, ' ')
      .replace(/\n/g, '<br>');

    document.getElementById('monthlyReportContentMd').innerHTML = html;
    
    var form = document.getElementById('monthlyReportReviewForm');
    var btn = form.querySelector('button[type="submit"]');
    if (currentUser.role !== 'admin') {
      btn.style.display = 'none';
      document.getElementById('reviewReportComments').disabled = true;
    } else {
      btn.style.display = 'inline-flex';
      document.getElementById('reviewReportComments').disabled = false;
    }

    document.getElementById('monthlyReportReviewModal').classList.add('active');
  } catch (e) {
    toast(e.message, 'error');
  }
};

document.getElementById('btnCloseMonthlyReviewModal').onclick = function() {
  document.getElementById('monthlyReportReviewModal').classList.remove('active');
};

document.getElementById('monthlyReportReviewForm').onsubmit = async function(e) {
  e.preventDefault();
  var id = document.getElementById('reviewReportId').value;
  var comments = document.getElementById('reviewReportComments').value;
  try {
    await api('/reports/monthly/' + id + '/review', {
      method: 'PUT',
      body: JSON.stringify({ review_comments: comments })
    });
    toast('Report signed off successfully!');
    document.getElementById('monthlyReportReviewModal').classList.remove('active');
    loadMonthlyReports();
  } catch (err) {
    toast(err.message, 'error');
  }
};

var reportTypeSelect = document.getElementById('reportTypeSelect');
if (reportTypeSelect) {
  reportTypeSelect.onchange = function() {
    var val = this.value;
    document.getElementById('reportMonthInputGroup').style.display = (val === 'monthly') ? 'block' : 'none';
    document.getElementById('reportYearlyInputGroup').style.display = (val === 'yearly') ? 'block' : 'none';
    document.getElementById('reportCustomInputGroup').style.display = (val === 'custom') ? 'flex' : 'none';
  };
}

document.getElementById('btnGenerateMonthlyReport').onclick = async function() {
  var userId = document.getElementById('monthlyReportUserSelect').value;
  if (!userId) {
    toast('Please select a user', 'error');
    return;
  }
  
  var type = reportTypeSelect ? reportTypeSelect.value : 'monthly';
  var payload = { user_id: parseInt(userId), type: type };
  
  if (type === 'monthly') {
    var month = document.getElementById('monthlyReportMonthInput').value;
    if (!month) {
      toast('Please select a month', 'error');
      return;
    }
    payload.month = month;
  } else if (type === 'yearly') {
    var year = document.getElementById('reportFinancialYearSelect').value;
    if (!year) {
      toast('Please select a financial year', 'error');
      return;
    }
    payload.year = year;
  } else if (type === 'custom') {
    var start = document.getElementById('reportStartDateInput').value;
    var end = document.getElementById('reportEndDateInput').value;
    if (!start || !end) {
      toast('Please select start and end dates', 'error');
      return;
    }
    payload.startDate = start;
    payload.endDate = end;
  }
  
  var btn = this;
  btn.disabled = true;
  btn.innerHTML = '<span class="material-symbols-rounded spin">autorenew</span> Compiling...';
  
  try {
    await api('/reports/monthly/generate', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    toast('Performance report generated!');
    loadMonthlyReports();
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span class="material-symbols-rounded">bolt</span> Compile Report';
  }
};

function populateAdminSelects() {
  var uSelect1 = document.getElementById('monthlyReportUserSelect');
  if (uSelect1) {
    uSelect1.innerHTML = '<option value="">Select User...</option>' + users.map(function(u) {
      return '<option value="' + u.id + '">' + escapeHtml(u.display_name) + '</option>';
    }).join('');
  }
}

/* ===== GIT ACTIONS & RELEASE TAGS ===== */
var promoteBtn = document.getElementById('promoteDevelopBtn');
if (promoteBtn) {
  promoteBtn.onclick = function() {
    openGitTagModal('promote');
  };
}

var deployBtn = document.getElementById('deployProductionBtn');
if (deployBtn) {
  deployBtn.onclick = function() {
    triggerDeployToProduction();
  };
}

var activeGitAction = null;

window.openGitTagModal = function(action) {
  activeGitAction = action;
  var modal = document.getElementById('gitTagModal');
  var input = document.getElementById('gitTagInput');
  if (modal) {
    modal.style.display = 'flex';
    input.value = '';
    input.focus();
  }
};

window.closeGitTagModal = function() {
  var modal = document.getElementById('gitTagModal');
  if (modal) modal.style.display = 'none';
  activeGitAction = null;
};

var cancelTagBtn = document.getElementById('cancelGitTagBtn');
if (cancelTagBtn) cancelTagBtn.onclick = closeGitTagModal;

var gitTagForm = document.getElementById('gitTagForm');
if (gitTagForm) {
  gitTagForm.onsubmit = async function(e) {
    e.preventDefault();
    var tagVal = document.getElementById('gitTagInput').value.trim();
    closeGitTagModal();
    if (activeGitAction === 'promote') {
      await triggerPromoteDevelop(tagVal);
    }
  };
}

async function triggerPromoteDevelop(tagName) {
  var boardId = currentBoardId;
  if (!boardId) return;
  toast('Promoting develop to main...', 'info');
  try {
    var response = await api('/boards/' + boardId + '/git-promote-develop', 'POST', { tagName: tagName || undefined });
    if (response && response.success) {
      toast('Successfully promoted develop to main branch!', 'success');
      loadGitDashboard();
    } else {
      toast(response.message || 'Promotion failed', 'error');
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function triggerDeployToProduction() {
  var boardId = currentBoardId;
  if (!boardId) return;
  toast('Deploying to production server...', 'info');
  try {
    var response = await api('/boards/' + boardId + '/git-deploy-production', 'POST');
    if (response && response.success) {
      toast('Successfully deployed to production server!', 'success');
      loadGitDashboard();
    } else {
      toast(response.message || 'Deployment failed', 'error');
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

var closeTimelineBtn = document.getElementById('closeTimelineBtn');
if (closeTimelineBtn) {
  closeTimelineBtn.onclick = function() {
    document.getElementById('timelineModal').style.display = 'none';
  };
}

// Global backdrop overlay click handler to close modals
document.addEventListener('click', function(e) {
  if (e.target.classList.contains('modal-overlay')) {
    if (e.target.id === 'timelineModal') {
      e.target.style.display = 'none';
    } else if (e.target.id === 'gitTagModal') {
      closeGitTagModal();
    } else if (e.target.id === 'userReportOverlay') {
      closeUserReport();
    } else {
      e.target.classList.remove('active');
    }
  }
});

var syncGitBtn = document.getElementById('syncGitBtn');
if (syncGitBtn) {
  syncGitBtn.onclick = async function() {
    var boardId = currentBoardId;
    if (!boardId) return;
    syncGitBtn.disabled = true;
    syncGitBtn.innerHTML = '<span class="material-symbols-rounded spin" style="font-size:1rem; animation:spin 0.8s linear infinite;">autorenew</span> Syncing...';
    toast('Syncing repository with remote...', 'info');
    try {
      var response = await api('/boards/' + boardId + '/git-sync', 'POST');
      if (response && response.success) {
        toast('Repository synchronized successfully!', 'success');
        loadGitDashboard();
      } else {
        toast(response.message || 'Sync failed', 'error');
      }
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      syncGitBtn.disabled = false;
      syncGitBtn.innerHTML = '<span class="material-symbols-rounded" style="font-size:1rem">sync</span> Sync Remote';
    }
  };
}

var backupWorkspacesBtn = document.getElementById('backupWorkspacesBtn');
if (backupWorkspacesBtn) {
  backupWorkspacesBtn.onclick = async function() {
    backupWorkspacesBtn.disabled = true;
    backupWorkspacesBtn.innerHTML = '<span class="material-symbols-rounded spin" style="font-size:1rem; animation:spin 0.8s linear infinite;">autorenew</span> Backing up...';
    toast('Backing up all developer workspaces to remote branches...', 'info');
    try {
      var response = await api('/tasks/backup-now', 'POST');
      if (response && response.success) {
        toast('All developer workspaces backed up successfully!', 'success');
        loadGitDashboard();
      } else {
        toast(response.message || 'Backup failed', 'error');
      }
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      backupWorkspacesBtn.disabled = false;
      backupWorkspacesBtn.innerHTML = '<span class="material-symbols-rounded" style="font-size:1rem">backup</span> Backup Workspaces';
    }
  };
}

window.showBranchInstructionsModal = function(title, branchName) {
  var modalId = 'gitBranchInstructionsModal';
  var modal = document.getElementById(modalId);
  if (!modal) {
    modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = modalId;
    modal.innerHTML = 
      '<div class="modal" style="max-width:500px; padding:2rem; background:rgba(18,26,47,0.95); border:1px solid rgba(99,102,241,0.3); border-radius:var(--radius-lg); box-shadow:0 0 40px rgba(99,102,241,0.2); backdrop-filter:blur(25px); color:#fff; text-align:center;">' +
        '<div style="background:rgba(99,102,241,0.1); width:64px; height:64px; border-radius:50%; display:flex; align-items:center; justify-content:center; margin:0 auto 1.25rem;">' +
          '<span class="material-symbols-rounded" style="font-size:2rem; color:var(--accent-indigo)">terminal</span>' +
        '</div>' +
        '<h3 style="margin:0 0 0.5rem; font-size:1.4rem; font-weight:800; font-family:\'Sora\',sans-serif;">Development Guide Ready</h3>' +
        '<p style="margin:0 0 1.25rem; font-size:0.9rem; color:var(--text-secondary); line-height:1.5;">Task: <b id="gibTaskTitle" style="color:var(--text-primary);"></b><br>Run these commands on your local machine to check out this branch:</p>' +
        '<div style="background:rgba(0,0,0,0.35); border:1px solid rgba(255,255,255,0.06); border-radius:var(--radius-md); padding:1rem; text-align:left; font-family:\'JetBrains Mono\', monospace; font-size:0.85rem; margin-bottom:1.5rem; line-height:1.6; user-select:all; white-space:pre;" id="gibCommands">' +
        '</div>' +
        '<div style="display:flex; gap:0.75rem; justify-content:center;">' +
          '<button class="btn btn-secondary btn-sm" id="gibCopyBtn" style="padding:0.5rem 1rem;"><span class="material-symbols-rounded" style="font-size:1rem; vertical-align:middle; margin-right:0.3rem;">content_copy</span> Copy Commands</button>' +
          '<button class="btn btn-primary btn-sm" id="gibCloseBtn" style="padding:0.5rem 1rem;">Got it</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);
  }
  
  document.getElementById('gibTaskTitle').textContent = title;
  
  var cmdString = '# Fetch all remote branches\ngit fetch origin\n\n# Switch to the task branch\ngit checkout ' + branchName;
  document.getElementById('gibCommands').textContent = cmdString;
  
  document.getElementById('gibCopyBtn').onclick = function() {
    navigator.clipboard.writeText(cmdString);
    toast('Git commands copied to clipboard!', 'success');
  };
  
  document.getElementById('gibCloseBtn').onclick = function() {
    modal.classList.remove('active');
  };
  
  modal.classList.add('active');
};

window.checkoutCommit = async function(hash) {
  var boardId = currentBoardId;
  if (!boardId) return;
  if (!confirm('Are you sure you want to checkout commit version: ' + hash.substring(0, 7) + '? This will switch your working directory to this commit (detached HEAD).')) return;
  toast('Checking out commit ' + hash.substring(0, 7) + '...', 'info');
  try {
    var response = await api('/boards/' + boardId + '/git-checkout-commit', {
      method: 'POST',
      body: JSON.stringify({ commitHash: hash })
    });
    if (response && response.success) {
      toast('Workspace successfully checked out to version ' + hash.substring(0, 7), 'success');
      loadGitDashboard();
    } else {
      toast(response.message || 'Checkout failed', 'error');
    }
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.viewDiff = async function(commit, file) {
  var boardId = currentBoardId;
  if (!boardId) return;
  var title = file ? 'File Diff: ' + file : (commit ? 'Commit Diff: ' + commit.substring(0, 7) : 'Workspace Unstaged Diff');
  document.getElementById('gitDiffModalTitle').textContent = title;
  document.getElementById('gitDiffContainer').innerHTML = '<div style="text-align:center; padding:2rem; color:var(--text-secondary);"><span class="material-symbols-rounded spin" style="font-size:2rem; animation:spin 1s linear infinite;">sync</span> Loading diff...</div>';
  document.getElementById('gitDiffModal').classList.add('active');
  
  try {
    var url = '/boards/' + boardId + '/git-diff';
    var params = [];
    if (commit) params.push('commit=' + encodeURIComponent(commit));
    if (file) params.push('file=' + encodeURIComponent(file));
    if (params.length) url += '?' + params.join('&');
    
    var response = await api(url);
    if (response && response.diff !== undefined) {
      if (!response.diff.trim()) {
        document.getElementById('gitDiffContainer').innerHTML = '<div style="text-align:center; padding:2rem; color:var(--text-secondary);">No changes detected / clean diff</div>';
      } else {
        var lines = response.diff.split('\n');
        var highlighted = lines.map(function(line) {
          var escaped = escapeHtml(line);
          if (line.indexOf('+') === 0 && line.indexOf('+++') !== 0) {
            return '<span style="color:#22c55e; background:rgba(34,197,94,0.08); display:block; padding:0 0.25rem;">' + escaped + '</span>';
          } else if (line.indexOf('-') === 0 && line.indexOf('---') !== 0) {
            return '<span style="color:#ef4444; background:rgba(239,68,68,0.08); display:block; padding:0 0.25rem;">' + escaped + '</span>';
          } else if (line.indexOf('@@') === 0) {
            return '<span style="color:#3b82f6; font-weight:bold; display:block; padding:0 0.25rem;">' + escaped + '</span>';
          } else if (line.indexOf('diff') === 0 || line.indexOf('index') === 0) {
            return '<span style="color:#eab308; font-weight:bold; display:block; padding:0 0.25rem;">' + escaped + '</span>';
          }
          return '<span>' + escaped + '</span>';
        }).join('\n');
        document.getElementById('gitDiffContainer').innerHTML = highlighted;
      }
    } else {
      document.getElementById('gitDiffContainer').textContent = 'Failed to load diff: ' + (response.message || 'Unknown response');
    }
  } catch (err) {
    document.getElementById('gitDiffContainer').textContent = 'Error: ' + err.message;
  }
};

var closeGitDiffBtn = document.getElementById('closeGitDiffBtn');
if (closeGitDiffBtn) {
  closeGitDiffBtn.onclick = function() {
    document.getElementById('gitDiffModal').classList.remove('active');
  };
}

// Space Galaxy Click Graphic Effects
document.addEventListener('click', function(e) {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.contentEditable === 'true') {
    return;
  }
  
  var ripple = document.createElement('div');
  ripple.className = 'galaxy-click-ripple';
  ripple.style.transform = 'translate3d(calc(' + e.clientX + 'px - 50%), calc(' + e.clientY + 'px - 50%), 0)';
  document.body.appendChild(ripple);
  setTimeout(function() { if (ripple.parentNode) ripple.parentNode.removeChild(ripple); }, 800);

  const numStars = 5;
  for (let i = 0; i < numStars; i++) {
    var star = document.createElement('div');
    star.className = 'galaxy-click-star';
    
    var angle = Math.random() * Math.PI * 2;
    var distance = 25 + Math.random() * 60;
    var tx = Math.cos(angle) * distance;
    var ty = Math.sin(angle) * distance;
    var size = 4 + Math.random() * 6;
    
    star.style.width = size + 'px';
    star.style.height = size + 'px';
    star.style.transform = 'translate3d(' + e.clientX + 'px, ' + e.clientY + 'px, 0) scale(1)';
    star.style.setProperty('--tx', (e.clientX + tx) + 'px');
    star.style.setProperty('--ty', (e.clientY + ty) + 'px');
    
    const colors = ['#6366f1', '#06b6d4', '#ec4899', '#ffffff', '#a855f7'];
    star.style.background = colors[Math.floor(Math.random() * colors.length)];
    star.style.boxShadow = '0 0 8px ' + star.style.background;
    
    document.body.appendChild(star);
    
    (function(el) {
      setTimeout(function() { if (el.parentNode) el.parentNode.removeChild(el); }, 750);
    })(star);
  }
});

/* ===== INIT ===== */
checkSession();
initAdminCustomization();
