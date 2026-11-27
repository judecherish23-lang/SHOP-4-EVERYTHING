import { NextResponse } from 'next/server';
import nodemailer from 'nodemailer';

export async function GET() {
  return NextResponse.json({ alive: true, message: 'Route is working' });
}

export async function POST(req: Request) {
  try {
    const { to, subject, type, message, storeName } = await req.json();

    // 🛡️ Safety check: if any field is missing, return JSON immediately
    if (!to || !subject || !message) {
      return NextResponse.json(
        { success: false, error: 'Missing required fields: to, subject, message' },
        { status: 400 }
      );
    }

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: 'judecherish23@gmail.com',
        pass: process.env.GMAIL_APP_PASSWORD,
      },
    });

    const buttonText =
      type === 'welcome'
        ? 'COMPLETE YOUR REGISTRATION'
        : type === 'order_alert'
          ? 'OPEN ADMIN DASHBOARD'
          : 'VIEW LATEST UPDATES';
    const greetingText = type === 'order_alert' ? 'Dear Admin,' : 'Dear Member,';
    const siteUrl = 'https://shop-4-everything.vercel.app';

    const htmlTemplate = `
      <div style="background-color: #050308; color: #ffffff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 40px 20px; margin: 0;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #0d0814; border-radius: 12px; overflow: hidden; border: 1px solid #6b21a8;">
          <div style="text-align: center; padding: 30px 20px; border-bottom: 2px solid #3b0764;">
            <h1 style="color: #fff; margin: 0; font-size: 24px; font-weight: 800;">${storeName || 'SHOP4EVERYTHING'}</h1>
            <p style="color: #9333ea; font-size: 13px; font-weight: bold; margin-top: 8px;">${type === 'order_alert' ? 'NEW PURCHASE ALERT' : 'OFFICIAL NOTIFICATION'}</p>
          </div>
          <div style="padding: 40px 30px;">
            <h2 style="color: #fff; margin-top: 0; font-size: 20px;">${greetingText}</h2>
            <p style="color: #e9d5ff; font-size: 16px; line-height: 1.6; margin-bottom: 30px;">
              ${message ? message.replace(/\n/g, '<br/>') : ''}
            </p>
            <div style="text-align: center; margin-top: 40px;">
              <a href="${siteUrl}" style="display: inline-block; background-color: #581c87; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 30px; font-weight: 800; font-size: 14px; text-transform: uppercase;">
                ${buttonText}
              </a>
            </div>
          </div>
          <div style="background-color: #000; padding: 20px; text-align: center;">
            <p style="color: #a1a1aa; font-size: 12px; margin: 0;">© ${new Date().getFullYear()} ${storeName || 'SHOP4EVERYTHING'}. All rights reserved.</p>
          </div>
        </div>
      </div>
    `;

    const recipients = Array.isArray(to) ? to : [to];

    const emailPromises = recipients.map((recipient) =>
      transporter.sendMail({
        from: `"${storeName || 'SHOP4EVERYTHING'}" <judecherish23@gmail.com>`,
        to: recipient,
        subject: subject || 'Store Update',
        html: htmlTemplate,
      })
    );

    await Promise.all(emailPromises);
    return NextResponse.json({ success: true });

  } catch (error: any) {
    console.error('Email API Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}