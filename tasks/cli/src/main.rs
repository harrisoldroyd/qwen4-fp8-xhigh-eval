fn main() {
    if let Err(error) = opctl::cli::main_entry() {
        eprintln!("opctl: {}", opctl::error::chain_string(&error));
        std::process::exit(1);
    }
}
