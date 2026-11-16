import { Resend } from "resend"

let resendClient: Resend | null = null

/**
 * Resolve the Resend client lazily. Creating it at module scope throws when
 * RESEND_API_KEY is missing, which happens while the route module is being
 * imported — before the handler's try/catch can run — and Next/Vercel then
 * answers with an HTML 500 page instead of our JSON error.
 */
function getResendClient() {
  const apiKey = process.env.RESEND_API_KEY

  if (!apiKey) {
    throw new Error(
      "RESEND_API_KEY is not configured on the server. Add it to the environment variables and redeploy."
    )
  }

  if (!resendClient) resendClient = new Resend(apiKey)
  return resendClient
}

interface SendEmailOptions {
  to: string | string[]
  cc?: string | string[]
  bcc?: string | string[]
  subject: string
  html: string
  from?: string
  category?: "auth" | "ordinary"
  attachments?: {
    filename: string
    content: string // Base64 encoded string
  }[]
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Normalize a recipient field (string or array) into a clean list of addresses.
 * Accepts comma/semicolon-separated strings, trims whitespace, drops empties.
 */
function normalizeRecipients(
  value: string | string[] | undefined
): string[] | undefined {
  if (!value) return undefined
  const list = Array.isArray(value) ? value : value.split(/[,;]/)
  const cleaned = list.map((entry) => entry.trim()).filter(Boolean)
  return cleaned.length > 0 ? cleaned : undefined
}

/**
 * Validate recipients before sending. Throws immediately (halting the send)
 * if any address is malformed, naming the field and the offending addresses.
 */
function validateRecipients(
  field: "to" | "cc" | "bcc",
  list: string[] | undefined
) {
  if (!list) return
  const invalid = list.filter((entry) => !EMAIL_REGEX.test(entry))
  if (invalid.length > 0) {
    throw new Error(
      `Invalid email address in "${field}": ${invalid.join(", ")}. ` +
        `Each address must follow the format email@example.com.`
    )
  }
}

/**
 * Shared utility for sending emails via Resend.
 * This can be used in server-side routes or background jobs.
 */
export async function sendEmail({
  to,
  cc,
  bcc,
  subject,
  html,
  from,
  category,
  attachments,
}: SendEmailOptions) {
  const toList = normalizeRecipients(to)
  const ccList = normalizeRecipients(cc)
  const bccList = normalizeRecipients(bcc)

  if (!toList) {
    throw new Error('Missing or empty recipient in "to".')
  }
  validateRecipients("to", toList)
  validateRecipients("cc", ccList)
  validateRecipients("bcc", bccList)

  const defaultFrom =
    category === "auth"
      ? process.env.RESEND_FROM_EMAIL_AUTH ||
        process.env.RESEND_FROM_EMAIL ||
        "Nexus <onboarding@nids.anugerahbuanasriwijaya.co.id>"
      : from || process.env.RESEND_FROM_EMAIL || "Nexus <onboarding@nids.anugerahbuanasriwijaya.co.id>"
  try {
    const { data, error } = await getResendClient().emails.send({
      from: from || defaultFrom,
      to: toList,
      cc: ccList,
      bcc: bccList,
      subject,
      html,
      attachments,
    })

    if (error) {
      console.error("Email Service Error:", error)
      throw new Error(error.message)
    }

    return { success: true, id: data?.id }
  } catch (err: any) {
    console.error("Email Service Unexpected Error:", err)
    throw err
  }
}

/**
 * Predefined email templates
 */
export const emailTemplates = {
  invitation: (fullName: string, inviteLink: string) => ({
    subject: "Welcome to Nexus - Complete Your Account",
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px; background: linear-gradient(180deg,rgba(0, 209, 129, 1) 0%, rgba(255, 255, 255, 1) 25%);">
        <h1 style="color: #0f172a; font-size: 24px; margin-bottom: 16px;">Welcome to Nexus</h1>
		<h3>Hello ${fullName || "there"},</h3>
        <p style="color: #475569; font-size: 16px; line-height: 24px">
          Your account for Nexus has been approved! To get started, please click the button below to set your password.
		</p>
		<hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 32px 0;">
		<p style="color: #475569; font-size: 16px; line-height: 24px">
		  Akun Nexus Anda telah disetujui! Untuk memulai, silakan klik tombol di bawah ini untuk mengatur kata sandi Anda.
        </p>
		<hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 32px 0;">
        <div style="margin: 32px 0;">
          <a href="${inviteLink}" style="background-color: #2563eb; color: white; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; display: inline-block;">
            Activate Account
          </a>
        </div>
        <p style="color: #94a3b8; font-size: 14px; line-height: 20px;">
          If the button doesn't work, copy and paste this link into your browser:<br>
          <span style="color: #2563eb; word-break: break-all;">${inviteLink}</span>
        </p>
        <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 32px 0;">
        <p style="color: #94a3b8; font-size: 12px; text-align: center;">
          &copy; ${new Date().getFullYear()} Nexus. All rights reserved.
        </p>
      </div>
    `,
  }),

  forgotPassword: (fullName: string, resetLink: string) => ({
    subject: "Password Reset Request - Nexus",
    html: `
	  <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px;background: linear-gradient(180deg,rgba(235, 192, 0, 1) 0%, rgba(255, 255, 255, 1) 25%);">
        <h1 style="color: #0f172a; font-size: 24px; margin-bottom: 16px;">Reset Your Password</h1>
		<h3>Hello ${fullName || "there"},</h3>
        <p style="color: #475569; font-size: 16px; line-height: 24px">
          We received a request to reset the password for your Nexus account. Click the button below to choose a new password.
		  <p style="color: #94a3b8; font-size: 14px; line-height: 20px;">
          If you didn't request this, you can safely ignore this email. The link will expire in 24 hours.<br><br>
		  </p>
        </p>
		<hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 32px 0;">
        <p style="color: #475569; font-size: 16px; line-height: 24px">
          Kami menerima permintaan untuk mengatur ulang kata sandi akun Nexus Anda. Klik tombol di bawah ini untuk memilih kata sandi baru.
		  <p style="color: #94a3b8; font-size: 14px; line-height: 20px;">
          Jika Anda tidak meminta ini, Anda dapat mengabaikan email ini. Tautan akan kedaluwarsa dalam 24 jam.<br><br>
		  </p>
        </p>
		<hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 32px 0;">
        <div style="margin: 32px 0;">
          <a href="${resetLink}" style="background-color: #2563eb; color: white; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; display: inline-block;">
            Reset Password
          </a>
        </div>
		<p style="color: #94a3b8; font-size: 14px; line-height: 20px;">
          If the button doesn't work, copy and paste this link into your browser:<br>
          <span style="color: #2563eb; word-break: break-all;">${resetLink}</span>
        </p>
		
        <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 32px 0;">
        <p style="color: #94a3b8; font-size: 12px; text-align: center;">
          &copy; ${new Date().getFullYear()} Nexus. All rights reserved.
        </p>
      </div>
    `,
  }),

  deactivation: (fullName: string) => ({
    subject: "Account Deactivated - Nexus",
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px;background: linear-gradient(180deg,rgba(209, 0, 80, 1) 0%, rgba(255, 255, 255, 1) 25%);">
        <h1 style="color: #0f172a; font-size: 24px; margin-bottom: 16px;">Account Deactivated</h1>
		<h3>Hello ${fullName || "there"},</h3>
		<p style="color: #475569; font-size: 16px; line-height: 24px;">
          We would like to inform you that your account for Nexus has been deactivated. You will no longer be able to log in or access Nexus.
		</p>
		<p style="color: #475569; font-size: 16px; line-height: 24px;">
		  If you believe this is a mistake, please contact your system administrator.
		</p>
		<hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 32px 0;">
		<p style="color: #475569; font-size: 16px; line-height: 24px;">
		  Kami ingin memberitahukan bahwa akun Nexus Anda telah dinonaktifkan. Anda tidak akan lagi dapat masuk atau mengakses Nexus.
        </p>
        <p style="color: #475569; font-size: 16px; line-height: 24px;">
		  Jika Anda yakin ini adalah kesalahan, silakan hubungi administrator sistem Anda.
        </p>
        <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 32px 0;">
        <p style="color: #94a3b8; font-size: 12px; text-align: center;">
          &copy; ${new Date().getFullYear()} Nexus. All rights reserved.
        </p>
      </div>
    `,
  }),

  // Placeholder for future use
  invoice: (orderId: string, amount: string) => ({
    subject: `Invoice for Order #${orderId}`,
    html: `<h1>Invoice</h1><p>Amount: ${amount}</p>`,
  }),

  quotation: (
    companyName: string,
    quotationNumber: string,
    content: string
  ) => ({
    subject: `Quotation ${quotationNumber} from PT Anugerah Buana Sriwijaya`,
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px;">
        <h1 style="color: #0f172a; font-size: 24px; margin-bottom: 16px;">Quotation ${quotationNumber}</h1>
        <p style="color: #475569; font-size: 16px; line-height: 24px">
          Dear ${companyName},
        </p>
        <p style="color: #475569; font-size: 16px; line-height: 24px">
          Please find below the details of your quotation.
        </p>
        <div style="background-color: #f8fafc; padding: 16px; border-radius: 6px; margin: 24px 0;">
          ${content}
        </div>
        <p style="color: #475569; font-size: 16px; line-height: 24px">
          For full details including terms and bank accounts, please refer to the attached document in the portal.
        </p>
        <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 32px 0;">
        <p style="color: #94a3b8; font-size: 12px; text-align: center;">
          &copy; ${new Date().getFullYear()} PT Anugerah Buana Sriwijaya. All rights reserved.
        </p>
      </div>
    `,
  }),
}
