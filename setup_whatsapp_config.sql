-- Setup WhatsApp Configuration for Kaleva
-- This script configures the WhatsApp API integration

-- Insert WhatsApp configuration
INSERT INTO kaleva."WhatsAppConfig" (
    name,
    api_url,
    bearer_token,
    is_active,
    rate_limit_per_minute,
    timeout_seconds
) VALUES (
    'fandooq_whatsapp',
    'https://wa.fandooq.com/api/FANDOOQ/send-message',
    'YOUR_BEARER_TOKEN_HERE',  -- Replace with actual Bearer token
    true,
    10,  -- 10 messages per minute
    30   -- 30 seconds timeout
);

-- Grant permissions to service_role for WhatsApp tables
GRANT SELECT, INSERT, UPDATE ON kaleva."WhatsAppConfig" TO service_role;
GRANT SELECT, INSERT, UPDATE ON kaleva."WhatsAppMessageLog" TO service_role;
GRANT SELECT, INSERT, UPDATE ON kaleva."OtpCode" TO service_role;
GRANT SELECT, INSERT, UPDATE ON kaleva."RateLimit" TO service_role;
GRANT SELECT, INSERT, UPDATE ON kaleva."AuthAttempt" TO service_role;

-- Also grant to anon role for API access
GRANT SELECT ON kaleva."WhatsAppConfig" TO anon;
GRANT SELECT, INSERT, UPDATE ON kaleva."WhatsAppMessageLog" TO anon;
GRANT SELECT, INSERT, UPDATE ON kaleva."OtpCode" TO anon;
GRANT SELECT, INSERT, UPDATE ON kaleva."RateLimit" TO anon;
GRANT SELECT, INSERT, UPDATE ON kaleva."AuthAttempt" TO anon;

-- Verify the configuration
SELECT 
    name,
    api_url,
    CASE 
        WHEN bearer_token = 'YOUR_BEARER_TOKEN_HERE' THEN '⚠️  BEARER TOKEN NOT SET'
        ELSE '✅ Bearer token configured'
    END as token_status,
    is_active,
    rate_limit_per_minute,
    timeout_seconds,
    createdAt
FROM kaleva."WhatsAppConfig"
WHERE name = 'fandooq_whatsapp';
