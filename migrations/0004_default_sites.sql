INSERT INTO sites(id, owner_id, name, url, mode, adapter, created_at)
SELECT 'default-jarvis', 'owner', '贾维斯公益站', 'https://jarvisai.to', 'bookmark', 'none', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM sites WHERE owner_id = 'owner' AND rtrim(url, '/') = 'https://jarvisai.to');

INSERT INTO sites(id, owner_id, name, url, mode, adapter, created_at)
SELECT 'default-keyruo', 'owner', 'KeyRuo', 'https://keyruo.com', 'bookmark', 'none', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM sites WHERE owner_id = 'owner' AND rtrim(url, '/') = 'https://keyruo.com');

INSERT INTO sites(id, owner_id, name, url, mode, adapter, created_at)
SELECT 'default-kunsubapi', 'owner', 'kunsubapi', 'https://sub.kunsubapi.com', 'bookmark', 'none', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM sites WHERE owner_id = 'owner' AND rtrim(url, '/') = 'https://sub.kunsubapi.com');
