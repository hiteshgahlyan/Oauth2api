module.exports = {
    apps: [
        {
            name: 'ms-oauth2-api',
            script: 'vps.js',
            env: {
                NODE_ENV: 'production',
                PORT: process.env.PORT || 3000
            }
        }
    ]
};
