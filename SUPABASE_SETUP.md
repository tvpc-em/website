# Living Way Members Portal — Supabase Setup Guide

This guide connects your Living Way website to a free **Supabase** project so members can sign in with **Google** or an **Email Magic Link**, and access role- and group-protected schedules, retreat plans, Google Docs/Sheets, and shared information.

---

## Step 1: Create a Free Supabase Project (~2 minutes)

1. Go to [supabase.com](https://supabase.com) and click **Start your project** (free tier includes up to 50,000 monthly active users, no credit card required).
2. Create a new project (for example, `living-way-portal`) in a nearby region (e.g., **West US (Northern California)**).
3. Wait ~1 minute for the database to finish provisioning.

---

## Step 2: Run the Database & Security Schema (~1 minute)

1. In your Supabase Dashboard, open **SQL Editor** in the left sidebar and click **New query**.
2. Copy the entire contents of `supabase/schema.sql` from this repository and paste it into the editor.
3. Click **Run** (it creates the `profiles`, `groups`, `group_members`, `preapproved_emails`, and `resources` tables along with Row-Level Security policies).
4. Add your own email as the first **Pastor / Admin** by running one query in the SQL Editor (replace the email with yours):

```sql
insert into public.preapproved_emails (email, role, note)
values ('your-email@gmail.com', 'admin', 'Initial Pastor / Admin')
on conflict (email) do update set role = 'admin';
```

---

## Step 3: Configure Authentication URLs & Email Magic Link (~1 minute)

1. In Supabase, go to **Authentication → URL Configuration**.
2. Set **Site URL** to your live website URL (for example: `https://your-site.pages.dev` or your custom domain).
3. Under **Redirect URLs**, add:
   - `https://your-site.pages.dev/members.html`
   - `https://your-site.pages.dev/members`
   - *(If testing locally, also add `http://localhost:8000/members.html`)*
4. Go to **Authentication → Providers → Email** and make sure **Enable Email provider** is turned **ON**. (Email Magic Links work automatically!)

---

## Step 4: Enable "Sign in with Google" (~3 minutes)

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create (or select) a project for TVPC / Living Way.
2. Open **APIs & Services → OAuth consent screen**:
   - Choose **External** → fill in App Name (`Living Way — TVPC English Ministry`), User Support Email, and Developer Contact Email → Save.
   - Publish the consent screen (or add test users while testing).
3. Open **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - Authorized JavaScript origins: `https://your-site.pages.dev`
   - Authorized redirect URIs: copy the **Callback URL** shown in Supabase under **Authentication → Providers → Google** (looks like `https://<your-project-ref>.supabase.co/auth/v1/callback`).
4. Copy the generated **Client ID** and **Client Secret** into Supabase under **Authentication → Providers → Google**, toggle **Enable Sign in with Google** to **ON**, and click **Save**.

---

## Step 5: Paste Your Keys into `supabase-config.js`

1. In Supabase, go to **Project Settings → API** (or **API Keys**).
2. Copy your **Project URL** and your **anon / publishable** key.
3. Open `supabase-config.js` in this repo and paste them in:

```js
window.LIVING_WAY_AUTH_CONFIG = {
  supabaseUrl: "https://your-project-ref.supabase.co",
  supabaseAnonKey: "your-anon-or-publishable-key",
};
```

4. Commit and push to `main`—Cloudflare Pages will deploy automatically!

---

## Step 6: Sharing Google Docs, Sheets & Drive Securely

Once signed in as **Pastor / Admin**, you can manage everything directly inside `members.html` without touching code:
- **Approve new members** in the **Admin Panel** (or pre-add their emails to the **Pre-Approved Allowlist** so they get instant access).
- **Assign tiers & Small Groups** (`Member`, `Leader`, `Pastor / Admin`, plus any number of Small Groups).
- **Add links to Google Docs, Sheets, Drive folders, Schedules, Retreat Plans, and Announcements**, choosing who can see each item (**All Members**, **Leaders & Pastors**, or a specific **Small Group**).

**Tip for maximum Google Drive security:** Create a free [Google Group](https://groups.google.com/) for approved members (and optionally one for leaders), then share your Google Drive folders/Docs/Sheets with that Google Group instead of "Anyone with the link." Because members sign in with Google, they can click any link in the Living Way Portal and open or collaborate on the Google Doc/Sheet seamlessly while outsiders stay blocked by Google.
