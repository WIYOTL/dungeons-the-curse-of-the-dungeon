window.DUNGEONS_SUPABASE_CONFIG = {
    // Supabase project URL and anon/publishable key are public client configuration.
    // Never put a server-side secret here.
    url: 'https://zfhgavnqixsfosvorjhc.supabase.co',
    anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpmaGdhdm5xaXhzZm9zdm9yamhjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY4MzM0MDksImV4cCI6MjExMjQwOTQwOX0.xRaIXIku5rEVgNpvfrytlzRmx6xPl2vifU_YTtnWbks'
};

window.supabaseConfigValid = function () {
    const config = window.DUNGEONS_SUPABASE_CONFIG || {};
    return Boolean(
        config.url && /^https:\/\/[^/]+\.supabase\.co\/?$/.test(config.url)
        && typeof config.anonKey === 'string' && config.anonKey.length >= 20
    );
};
