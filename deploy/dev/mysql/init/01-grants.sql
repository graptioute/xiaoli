-- 本地开发用：创建迁移账号
-- 对应 docs/design.md §17.1：应用账号和迁移账号分离
CREATE
USER IF NOT EXISTS 'xiaoli_migrate'@'%' IDENTIFIED BY 'devpassword';
GRANT ALL PRIVILEGES ON xiaoli.* TO
'xiaoli_migrate'@'%';
FLUSH
PRIVILEGES;
