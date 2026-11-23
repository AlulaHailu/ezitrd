-- Subdomains tenants may not claim. Run as ezitrd_platform (or migrator) after 0001.
-- Signup must check this table AND the tenant.subdomain regex AND uniqueness (case-insensitive: always lowercase first).
INSERT INTO reserved_subdomain (name) VALUES
  ('www'),('app'),('api'),('admin'),('administrator'),('root'),('platform'),('console'),('portal'),
  ('login'),('signin'),('signup'),('register'),('auth'),('sso'),('account'),('accounts'),('billing'),('pay'),('payment'),('payments'),
  ('mail'),('email'),('smtp'),('imap'),('pop'),('mx'),('ns'),('ns1'),('ns2'),('dns'),('ftp'),('sftp'),('vpn'),
  ('status'),('support'),('help'),('docs'),('blog'),('news'),('about'),('contact'),('legal'),('privacy'),('terms'),
  ('static'),('assets'),('cdn'),('img'),('images'),('files'),('uploads'),('media'),
  ('dev'),('staging'),('stage'),('test'),('testing'),('demo'),('sandbox'),('beta'),('alpha'),('preview'),
  ('dashboard'),('home'),('web'),('secure'),('security'),('abuse'),('postmaster'),('hostmaster'),('webmaster'),
  ('ezitrd'),('ezi'),('trd'),('selam'),('internal'),('system'),('null'),('undefined')
ON CONFLICT DO NOTHING;
-- NOTE: 'selam' is reserved because the mockups use "Selam Import & Wholesale PLC" as a fictional tenant. Remove if undesired.
