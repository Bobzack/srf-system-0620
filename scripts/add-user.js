#!/usr/bin/env node
/**
 * scripts/add-user.js
 * 新增使用者至白名單，或更新密碼
 *
 * 用法：
 *   node scripts/add-user.js --code OPR-002 --name "操作員B" --role operator --password "MyPass@123"
 *
 * 選項：
 *   --code     使用者編碼（必填，唯一識別碼）
 *   --name     顯示名稱（必填）
 *   --role     角色：admin | operator | viewer（必填）
 *   --password 明文密碼（必填，至少 8 字元）
 *   --deactivate  停用該帳號（加上此旗標即停用，無需 --password）
 *
 * 範例：
 *   node scripts/add-user.js --code OPR-002 --name "操作員B" --role operator --password "Secure@2026"
 *   node scripts/add-user.js --deactivate --code OPR-001
 */

'use strict';

const bcrypt = require('bcryptjs');
const fs     = require('fs');
const path   = require('path');

const USERS_FILE = path.join(__dirname, '../netlify/functions/_lib/users.json');
const SALT_ROUNDS = 10;
const VALID_ROLES = ['admin', 'operator', 'viewer'];

/* ─── 解析 CLI 參數 ─── */
const args = process.argv.slice(2);
const get  = (flag) => { const i = args.indexOf(flag); return i !== -1 ? args[i + 1] : null; };
const has  = (flag) => args.includes(flag);

const code       = get('--code');
const name       = get('--name');
const role       = get('--role');
const password   = get('--password');
const deactivate = has('--deactivate');

/* ─── 驗證 ─── */
if (!code) { console.error('錯誤：請指定 --code'); process.exit(1); }

if (!deactivate) {
  if (!name)     { console.error('錯誤：請指定 --name'); process.exit(1); }
  if (!role || !VALID_ROLES.includes(role)) {
    console.error(`錯誤：--role 必須是 ${VALID_ROLES.join(' | ')}`); process.exit(1);
  }
  if (!password || password.length < 8) {
    console.error('錯誤：--password 至少需要 8 個字元'); process.exit(1);
  }
}

/* ─── 執行 ─── */
(async () => {
  const users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));

  if (deactivate) {
    const idx = users.findIndex(u => u.code === code);
    if (idx === -1) { console.error(`找不到帳號：${code}`); process.exit(1); }
    users[idx].active = false;
    console.log(`帳號 ${code} 已停用`);
  } else {
    const hash = await bcrypt.hash(password, SALT_ROUNDS);
    const existing = users.findIndex(u => u.code === code);
    const entry = { name, code, role, active: true, passwordHash: hash };

    if (existing !== -1) {
      users[existing] = entry;
      console.log(`帳號 ${code} 已更新`);
    } else {
      users.push(entry);
      console.log(`帳號 ${code} 已新增`);
    }
  }

  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2) + '\n');
  console.log(`已寫入 ${USERS_FILE}`);
})();
