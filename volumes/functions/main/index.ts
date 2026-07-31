/**
 * Main router for Edge Functions.
 * Routes: /functions/v1/main/<function_name>
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import appointmentsListener from './appointments-listener/index.ts'
import createAuthUser from './create_auth_user/index.ts'
import dateAi from './date-ai/index.ts'
import deleteAuthUser from './delete_auth_user/index.ts'
import hrDocuments from './hr-documents/index.ts'
import invoiceAi from './invoice-ai/index.ts'
import invoiceToken from './invoice-token/index.ts'
import invoiceParse from './invoice-parse/index.ts'
import importClients from './import-clients/index.ts'
import loginSelectedAccount from './login_selected_account/index.ts'
import paylinkCreateInvoice from './paylink-create-invoice/index.ts'
import paylinkCreatePaymentLinkV1 from '../paylink-create-payment-link-v1/index.ts'
import productAi from './product-ai/index.ts'
import publicInvoice from './public-invoice/index.ts'
import requestPhoneOtp from './request_phone_otp/index.ts'
import requestPhoneOtpAppReview from '../request_phone_otp_app_review/index.ts'
import requestSignupOtp from './request_signup_otp/index.ts'
import seedBranchSettings from './seed-branch-settings/index.ts'
import seedPlatformAdmin from './seed_platform_admin/index.ts'
import serviceImageAi from './service-image-ai/index.ts'
import sendBroadcast from './send_broadcast/index.ts'
import sendFcmNotification from './send_fcm_notification/index.ts'
import sendInvoiceWhatsapp from './send_invoice_whatsapp/index.ts'
import smartAlerts from './smart-alerts/index.ts'
import verifyPhoneOtp from './verify_phone_otp/index.ts'
import verifyPhoneOtpAppReview from '../verify_phone_otp_app_review/index.ts'
import verifySignupOtp from './verify_signup_otp/index.ts'
import listUserSessions from './list_user_sessions/index.ts'
import revokeSession from './revoke_session/index.ts'
import registerFcmToken from './register_fcm_token/index.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-kaleva-module, x-user-id, x-user-type, x-company-id',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, PUT, DELETE'
}

const FUNCTION_NAMES = [
  'appointments-listener',
  'create_auth_user',
  'date-ai',
  'delete_auth_user',
  'hr-documents',
  'invoice-ai',
  'invoice-token',
  'invoice-parse',
  'import-clients',
  'login_selected_account',
  'paylink-create-invoice',
  'paylink-create-payment-link-v1',
  'product-ai',
  'public-invoice',
  'request_phone_otp',
  'request_phone_otp_app_review',
  'request_signup_otp',
  'seed-branch-settings',
  'seed_platform_admin',
  'service-image-ai',
  'send_broadcast',
  'send_fcm_notification',
  'send_invoice_whatsapp',
  'smart-alerts',
  'verify_phone_otp',
  'verify_phone_otp_app_review',
  'verify_signup_otp',
  'list_user_sessions',
  'revoke_session',
  'register_fcm_token'
]

const FUNCTION_HANDLERS: Record<string, (req: Request) => Promise<Response> | Response> = {
  'appointments-listener': appointmentsListener,
  'create_auth_user': createAuthUser,
  'date-ai': dateAi,
  'delete_auth_user': deleteAuthUser,
  'hr-documents': hrDocuments,
  'invoice-ai': invoiceAi,
  'invoice-token': invoiceToken,
  'invoice-parse': invoiceParse,
  'import-clients': importClients,
  'login_selected_account': loginSelectedAccount,
  'paylink-create-invoice': paylinkCreateInvoice,
  'paylink-create-payment-link-v1': paylinkCreatePaymentLinkV1,
  'product-ai': productAi,
  'public-invoice': publicInvoice,
  'request_phone_otp': requestPhoneOtp,
  'request_phone_otp_app_review': requestPhoneOtpAppReview,
  'request_signup_otp': requestSignupOtp,
  'seed-branch-settings': seedBranchSettings,
  'seed_platform_admin': seedPlatformAdmin,
  'service-image-ai': serviceImageAi,
  'send_broadcast': sendBroadcast,
  'send_fcm_notification': sendFcmNotification,
  'send_invoice_whatsapp': sendInvoiceWhatsapp,
  'smart-alerts': smartAlerts,
  'verify_phone_otp': verifyPhoneOtp,
  'verify_phone_otp_app_review': verifyPhoneOtpAppReview,
  'verify_signup_otp': verifySignupOtp,
  'list_user_sessions': listUserSessions,
  'revoke_session': revokeSession,
  'register_fcm_token': registerFcmToken
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const url = new URL(req.url)
  const pathParts = url.pathname.split('/').filter(Boolean)
  const mainIndex = pathParts.indexOf('main')

  if (mainIndex < 0) {
    return new Response(
      JSON.stringify({ success: false, message: 'Router expects /functions/v1/main/<function_name>' }),
      { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }

  const afterMain = pathParts.slice(mainIndex + 1)
  if (afterMain.length === 0 || afterMain[0] === '') {
    return new Response(
      JSON.stringify({ success: true, functions: FUNCTION_NAMES }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }

  const functionName = afterMain[0]
  const handler = FUNCTION_HANDLERS[functionName]

  if (!handler) {
    return new Response(
      JSON.stringify({ success: false, message: `Unknown function: ${functionName}` }),
      { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }

  const restParts = afterMain.slice(1)
  const newPath = `/functions/v1/${[functionName, ...restParts].join('/')}`
  const newUrl = new URL(req.url)
  newUrl.pathname = newPath

  const forwardReq = new Request(newUrl.toString(), req)
  return await handler(forwardReq)
})
