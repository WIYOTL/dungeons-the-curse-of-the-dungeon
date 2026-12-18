window.DUNGEONS_SUPABASE_CONFIG = {
    // Supabase project URL and anon/publishable key are public client configuration.
    // Never put a server-side secret here.
    url: 'https://zfhgavnqixsfosvorjhc.supabase.co',
    anonKey: 'sb_publishable_rhCudTta6tHITS5XuZykrw_7Y4JbrpW'
};

window.supabaseConfigValid = function () {
    const config = window.DUNGEONS_SUPABASE_CONFIG || {};
    return Boolean(
        config.url && /^https:\/\/[^/]+\.supabase\.co\/?$/.test(config.url)
        && typeof config.anonKey === 'string' && config.anonKey.length >= 20
    );
};
