export function configurePublicClient(client) {
  if (process.env.SUPABASE_URL || process.env.SUPABASE_ANON_KEY) {
    const url = new URL(process.env.SUPABASE_URL);
    const key = process.env.SUPABASE_ANON_KEY || '';
    let publicKey = key.startsWith('sb_publishable_');
    if (!publicKey && key.split('.').length === 3) {
      publicKey = JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role === 'anon';
    }
    if (!publicKey || url.protocol !== 'https:') throw new Error('Invalid public Supabase build configuration');

    for (const [name,value] of Object.entries({SUPABASE_URL:url.origin,SUPABASE_ANON_KEY:key})) {
      client = client.replace(new RegExp('^const ' + name + ' = .*?;', 'm'), ()=>'const ' + name + ' = ' + JSON.stringify(value) + ';');
    }
    return client;
  } else if (process.env.VERCEL) throw new Error('Missing public Supabase build configuration');
  return client;
}
