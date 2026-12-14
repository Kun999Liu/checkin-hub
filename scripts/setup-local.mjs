import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const password = randomBytes(18).toString('base64url');
const settings = [
  `ADMIN_PASSWORD=${password}`,
  `SESSION_SECRET=${randomBytes(32).toString('base64url')}`,
  `ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`,
  '',
].join('\n');

try {
  writeFileSync(new URL('../.dev.vars', import.meta.url), settings, { flag: 'wx', mode: 0o600 });
  console.log('本地配置已写入 .dev.vars，请在该文件查看管理员密码。');
} catch (error) {
  if (error.code === 'EEXIST') {
    console.log('.dev.vars 已存在，请使用现有配置。');
  } else {
    throw error;
  }
}
