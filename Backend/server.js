require("dotenv").config({ quiet: true });

const { createApp } = require("./src/app");
const { config } = require("./src/config");

const app = createApp();

// Vercel imports the app; everywhere else we listen ourselves.
if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`Server running at http://localhost:${config.port}`);
  });
}

module.exports = app;
