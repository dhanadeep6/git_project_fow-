const cron = require('node-cron');
const { queryAll } = require('../db/init');
const { sendEmail } = require('../utils/mailer');

// Store active cron jobs
let reminderJob = null;

/**
 * Checks for tasks that are due tomorrow or overdue and sends email reminders.
 */
async function sendTaskReminders() {
  console.log('⏰ Running daily task reminder check...');
  
  try {
    // Get tasks that are due tomorrow
    const dueTomorrowTasks = await queryAll(`
      SELECT t.id, t.title, t.due_date, t.board_id, b.name as board_name, u.display_name, u.username
      FROM tasks t
      JOIN users u ON t.assigned_to = u.id
      JOIN boards b ON t.board_id = b.id
      WHERE t.status != 'done' 
        AND t.due_date = date('now', '+1 day', 'localtime')
    `);

    // Get tasks that are overdue
    const overdueTasks = await queryAll(`
      SELECT t.id, t.title, t.due_date, t.board_id, b.name as board_name, u.display_name, u.username
      FROM tasks t
      JOIN users u ON t.assigned_to = u.id
      JOIN boards b ON t.board_id = b.id
      WHERE t.status != 'done'
        AND t.due_date < date('now', 'localtime')
    `);

    // Group tasks by user so we can send one email per user instead of multiple
    const userEmails = {};

    const addToUser = (task, type) => {
      if (!userEmails[task.username]) {
        userEmails[task.username] = {
          name: task.display_name,
          email: task.username.includes('@') ? task.username : `${task.username}@example.com`,
          dueTomorrow: [],
          overdue: []
        };
      }
      userEmails[task.username][type].push(task);
    };

    dueTomorrowTasks.forEach(t => addToUser(t, 'dueTomorrow'));
    overdueTasks.forEach(t => addToUser(t, 'overdue'));

    // Send aggregated emails
    for (const username in userEmails) {
      const data = userEmails[username];
      let textContent = `Hello ${data.name},\n\nHere is your task reminder summary:\n\n`;
      let htmlContent = `<p>Hello ${data.name},</p><p>Here is your task reminder summary:</p>`;

      if (data.overdue.length > 0) {
        textContent += `⚠️ OVERDUE TASKS:\n`;
        htmlContent += `<h3 style="color: red;">⚠️ Overdue Tasks</h3><ul>`;
        data.overdue.forEach(t => {
          textContent += `- [${t.board_name}] ${t.title} (Due: ${t.due_date})\n`;
          htmlContent += `<li><strong>[${t.board_name}]</strong> ${t.title} (Due: <em>${t.due_date}</em>)</li>`;
        });
        textContent += `\n`;
        htmlContent += `</ul>`;
      }

      if (data.dueTomorrow.length > 0) {
        textContent += `📅 DUE TOMORROW:\n`;
        htmlContent += `<h3>📅 Due Tomorrow</h3><ul>`;
        data.dueTomorrow.forEach(t => {
          textContent += `- [${t.board_name}] ${t.title}\n`;
          htmlContent += `<li><strong>[${t.board_name}]</strong> ${t.title}</li>`;
        });
        textContent += `\n`;
        htmlContent += `</ul>`;
      }

      await sendEmail(
        data.email,
        `ProjectFlow: You have ${data.overdue.length} overdue and ${data.dueTomorrow.length} upcoming tasks`,
        textContent,
        htmlContent
      );
    }

    console.log(`✅ Task reminders sent to ${Object.keys(userEmails).length} users.`);
  } catch (err) {
    console.error('❌ sendTaskReminders error:', err);
  }
}

/**
 * Start the daily cron job
 */
function startReminderCron() {
  if (reminderJob) {
    reminderJob.stop();
  }
  
  // Run every day at 8:00 AM
  reminderJob = cron.schedule('0 8 * * *', () => {
    sendTaskReminders();
  });
  
  console.log('⏰ Scheduled daily task reminders for 08:00 AM');
}

module.exports = {
  startReminderCron,
  sendTaskReminders // exported for testing or manual trigger if needed
};
