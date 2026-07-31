# 🎛️ Supabase Studio Access Guide - Self-Hosted Instance

## 🎯 **The Issue**

You're trying to access Supabase Studio at `https://supabase.fandooq.com/studio` but getting a 404 error. This is because the Studio interface is configured differently in self-hosted Supabase instances.

## ✅ **Correct URL Format**

Based on your Kong configuration, Supabase Studio is accessible at the **root path** of your domain:

### **🌐 Correct Studio URL:**
```
https://supabase.fandooq.com/
```

**NOT:** `https://supabase.fandooq.com/studio`

## 🔧 **Current Configuration Analysis**

### **✅ Your Current Setup:**

**1. Kong Proxy Configuration:**
- Kong is running on port `2020` (HTTP) and `2443` (HTTPS)
- Studio service routes to `http://studio:3000/` internally
- Kong routes the root path `/` to the Studio interface

**2. Studio Service:**
- Container: `supabase-studio`
- Internal port: `3000`
- Image: `supabase/studio:20240923-2e3e90c`
- Protected by Basic Authentication

**3. Authentication:**
- Username: `supabase` (from `DASHBOARD_USERNAME`)
- Password: `SecureDashboardPassword2024` (from `DASHBOARD_PASSWORD`)

## 🚀 **Access Instructions**

### **Step 1: Access the Studio**
```
URL: https://supabase.fandooq.com/
```

### **Step 2: Login Credentials**
```
Username: supabase
Password: SecureDashboardPassword2024
```

### **Step 3: Verify Access**
You should see the Supabase Studio dashboard with:
- Database management interface
- Authentication settings
- API documentation
- Edge Functions management
- Storage management

## 🔍 **Troubleshooting Steps**

### **1. Check Service Status**
```bash
# Navigate to your Supabase directory
cd /path/to/supabase-self-hosted

# Check if all services are running
docker compose ps

# Check studio service specifically
docker compose ps studio
```

**Expected Output:**
```
NAME              IMAGE                           STATUS
supabase-studio   supabase/studio:20240923-2e3e90c   Up (healthy)
```

### **2. Check Studio Service Logs**
```bash
# View studio service logs
docker compose logs studio

# Follow logs in real-time
docker compose logs -f studio
```

**Look for:**
- ✅ `Server ready on http://localhost:3000`
- ✅ `Studio started successfully`
- ❌ Any error messages or connection issues

### **3. Check Kong Gateway Logs**
```bash
# Check Kong proxy logs
docker compose logs kong

# Look for routing issues
docker compose logs kong | grep -i studio
```

### **4. Verify Network Connectivity**
```bash
# Test internal studio service
docker compose exec kong curl -I http://studio:3000/

# Test Kong routing
curl -I https://supabase.fandooq.com/
```

### **5. Check Environment Variables**
```bash
# Verify studio configuration
docker compose exec studio env | grep -E "SUPABASE|STUDIO"
```

**Expected Variables:**
```
SUPABASE_URL=http://kong:8000
SUPABASE_PUBLIC_URL=http://localhost:2020
SUPABASE_ANON_KEY=eyJhbGciOiJIUzI1NiIs...
STUDIO_DEFAULT_ORGANIZATION=Default Organization
STUDIO_DEFAULT_PROJECT=Default Project
```

## ⚙️ **Configuration Updates Needed**

### **1. Update Public URL for External Access**

**Current Issue:** Your `.env` file has:
```env
SUPABASE_PUBLIC_URL=http://localhost:2020
```

**Fix:** Update to your actual domain:
```env
SUPABASE_PUBLIC_URL=https://supabase.fandooq.com
```

### **2. Update Site URL for Authentication**

**Current Issue:**
```env
SITE_URL=http://localhost:2020
API_EXTERNAL_URL=http://localhost:2020
```

**Fix:** Update both to your domain:
```env
SITE_URL=https://supabase.fandooq.com
API_EXTERNAL_URL=https://supabase.fandooq.com
```

### **3. Apply Configuration Changes**
```bash
# Stop services
docker compose down

# Update .env file with correct URLs
nano .env

# Restart services
docker compose up -d

# Wait for services to be healthy
docker compose ps
```

## 🔐 **Security Considerations**

### **1. Change Default Credentials**
Update your `.env` file:
```env
DASHBOARD_USERNAME=your_secure_username
DASHBOARD_PASSWORD=your_very_secure_password_2024
```

### **2. Restrict Access (Optional)**
If you want to restrict Studio access to specific IPs, you can modify the Kong configuration.

### **3. Enable HTTPS**
Ensure your reverse proxy (nginx/cloudflare) is properly configured for HTTPS.

## 🧪 **Testing Studio Access**

### **1. Basic Access Test**
```bash
# Test with curl (should prompt for auth)
curl -I https://supabase.fandooq.com/

# Test with credentials
curl -u "supabase:SecureDashboardPassword2024" https://supabase.fandooq.com/
```

### **2. Browser Test**
1. Open `https://supabase.fandooq.com/`
2. Enter credentials when prompted
3. Verify you see the Studio interface

### **3. API Endpoints Test**
```bash
# Test API access through Kong
curl -H "apikey: YOUR_ANON_KEY" https://supabase.fandooq.com/rest/v1/

# Test auth endpoint
curl https://supabase.fandooq.com/auth/v1/settings
```

## 🚨 **Common Issues & Solutions**

### **Issue 1: 404 Not Found**
**Cause:** Trying to access `/studio` path
**Solution:** Use root path `/` instead

### **Issue 2: 401 Unauthorized**
**Cause:** Incorrect credentials or missing authentication
**Solution:** Use correct username/password from `.env` file

### **Issue 3: 502 Bad Gateway**
**Cause:** Studio service not running or unhealthy
**Solution:** Check service status and logs

### **Issue 4: Connection Refused**
**Cause:** Kong not routing properly or studio service down
**Solution:** Restart services and check configuration

### **Issue 5: Blank Page or Loading Issues**
**Cause:** Incorrect `SUPABASE_PUBLIC_URL` configuration
**Solution:** Update `.env` with correct domain

## 📋 **Quick Checklist**

**✅ Before Accessing Studio:**
- [ ] All Docker services are running (`docker compose ps`)
- [ ] Studio service is healthy
- [ ] Kong gateway is running
- [ ] `.env` file has correct domain URLs
- [ ] You know the correct credentials

**✅ Access Steps:**
- [ ] Go to `https://supabase.fandooq.com/` (root path)
- [ ] Enter username: `supabase`
- [ ] Enter password: `SecureDashboardPassword2024`
- [ ] Verify Studio interface loads

**✅ If Issues Persist:**
- [ ] Check service logs
- [ ] Verify network connectivity
- [ ] Test API endpoints
- [ ] Restart services if needed

## 🎉 **Success Indicators**

**You'll know Studio is working when you see:**
- ✅ Supabase Studio login page at root URL
- ✅ Successful authentication with your credentials
- ✅ Dashboard showing your project information
- ✅ Database tables and schemas visible
- ✅ Authentication settings accessible
- ✅ API documentation available

## 📞 **Next Steps**

Once you have Studio access:
1. **Verify Database:** Check that your Kaleva schema and tables are visible
2. **Test Authentication:** Verify your WhatsApp auth configuration
3. **Check Edge Functions:** Ensure your functions are deployed
4. **Review Logs:** Monitor authentication attempts and API usage
5. **Update Configuration:** Fine-tune settings as needed

**Your Supabase Studio should now be accessible at `https://supabase.fandooq.com/` with the credentials from your `.env` file!** 🚀
