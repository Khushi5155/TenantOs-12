const mongoose = require("mongoose");
const bcrypt = require("bcrypt");
const env = require("../config/env");
const connectDatabase = require("../config/database");
const Tenant = require("../models/Tenant");
const UserSchema = require("../models/User");

async function main() {
    const password = process.env.TENANTOS_SETUP_PASSWORD;

    if (!password || password.length < 8) {
        throw new Error("Password must contain at least 8 characters.");
    }

    await connectDatabase();

    const tenants = [
        { tenantId: "tenant_acme", email: "admin@acme.com", name: "Acme Admin" },
        { tenantId: "tenant_globex", email: "admin@globex.com", name: "Globex Admin" }
    ];

    for (const item of tenants) {
        const tenant = await Tenant.findOne({
            tenantId: item.tenantId,
            status: "active"
        }).lean();

        if (!tenant) {
            console.log(`SKIPPED: ${item.tenantId} is not active.`);
            continue;
        }

        const connection = await mongoose.createConnection(
            env.MASTER_DATABASE_URI,
            {
                dbName: tenant.databaseName,
                authSource: "admin",
                serverSelectionTimeoutMS: 10000
            }
        ).asPromise();

        try {
            const User = connection.models.User ||
                connection.model("User", UserSchema);

            const existing = await User.findOne({ email: item.email });
            const passwordHash = await bcrypt.hash(password, 12);

            await User.findOneAndUpdate(
                { email: item.email },
                {
                    $set: {
                        name: item.name,
                        passwordHash,
                        role: "admin",
                        status: "active"
                    }
                },
                {
                    upsert: true,
                    new: true,
                    runValidators: true,
                    setDefaultsOnInsert: true
                }
            );

            console.log(`${existing ? "UPDATED" : "CREATED"}: ${item.email}`);
        } finally {
            await connection.close();
        }
    }

    console.log("Admin account setup finished.");
}

main()
    .catch(error => {
        console.error("Setup failed:", error.message);
        process.exitCode = 1;
    })
    .finally(async () => {
        await mongoose.disconnect();
    });
