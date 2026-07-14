const nodemailer = require('nodemailer');

// Mock transport using ethereal email for testing
let transporter;

async function initMailer() {
  if (transporter) return transporter;
  
  if (process.env.SMTP_HOST) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: process.env.SMTP_PORT || 587,
      secure: process.env.SMTP_SECURE === 'true',
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS
      }
    });
  } else {
    // Generate test SMTP service account from ethereal.email
    let testAccount = await nodemailer.createTestAccount();
    transporter = nodemailer.createTransport({
      host: "smtp.ethereal.email",
      port: 587,
      secure: false, // true for 465, false for other ports
      auth: {
        user: testAccount.user, // generated ethereal user
        pass: testAccount.pass, // generated ethereal password
      },
    });
    console.log('📧 Configured Ethereal mock email transport for development.');
  }
  return transporter;
}

/**
 * Send an email notification
 * @param {string} to - Recipient email
 * @param {string} subject - Email subject
 * @param {string} text - Plain text body
 * @param {string} html - HTML body
 */
async function sendEmail(to, subject, text, html) {
  try {
    const tp = await initMailer();
    
    const info = await tp.sendMail({
      from: '"ProjectFlow Platform" <noreply@projectflow.local>', // sender address
      to: to, // list of receivers
      subject: subject, // Subject line
      text: text, // plain text body
      html: html, // html body
    });

    console.log('✉️ Email sent: %s', info.messageId);
    
    if (!process.env.SMTP_HOST) {
      // Preview only available when sending through an Ethereal account
      console.log('📧 Preview URL: %s', nodemailer.getTestMessageUrl(info));
    }
    
    return true;
  } catch (error) {
    console.error('Failed to send email:', error);
    return false;
  }
}

module.exports = { sendEmail };
