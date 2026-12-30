fn main() {
    // Everything here is GitHub's, so a store may be thrown away and read again (`.rebuild.sql`).
    // A table GitHub can't give back is named in the migration that rebuilds (`-- keep:`).
    sqlcheck::run(sqlcheck::Options {
        allow_rebuild: true,
        base: None,
    });
}
