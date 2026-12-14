# aws-sso: aws sso login with a made-up start address (no real account)
setup(){ mkdir -p ~/.aws; printf "[profile poc]\nsso_session = poc\nsso_account_id = 111111111111\nsso_role_name = none\nregion = us-east-1\n[sso-session poc]\nsso_start_url = https://a52poc-example.awsapps.com/start\nsso_region = us-east-1\nsso_registration_scopes = sso:account:access\n" > ~/.aws/config; }
CMD=(aws sso login --profile poc); VERSION_CMD="aws --version"
