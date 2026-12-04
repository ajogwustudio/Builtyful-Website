// Creates the owner login (or resets its password).
//   npm run create-admin
// It asks for an email and a password. The password is hidden as you type.
const readline = require("readline");
const db = require("../src/db");
const { hashPassword } = require("../src/auth");

function ask(question, hidden) {
    return new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
        rl.stdoutMuted = false;
        rl._writeToOutput = function (text) {
            if (rl.stdoutMuted) rl.output.write(text.includes("\n") ? "\n" : "");
            else rl.output.write(text);
        };
        rl.question(question, (answer) => {
            rl.close();
            if (hidden) process.stdout.write("\n");
            resolve(answer);
        });
        rl.stdoutMuted = !!hidden;
    });
}

(async () => {
    let email = process.env.ADMIN_EMAIL;
    let password = process.env.ADMIN_PASSWORD;

    if (!email) email = await ask("Owner email: ");
    if (!password) password = await ask("Password (at least 12 characters): ", true);

    email = String(email).trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        console.error("That does not look like an email address.");
        process.exit(1);
    }
    if (String(password).length < 12) {
        console.error("The password needs at least 12 characters.");
        process.exit(1);
    }

    const hash = hashPassword(String(password));
    const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    if (existing) {
        db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, existing.id);
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(existing.id);
        console.log(`Password updated for ${email}.`);
    } else {
        db.prepare("INSERT INTO users (email, password_hash) VALUES (?, ?)").run(email, hash);
        console.log(`Owner login created for ${email}.`);
    }
})();
