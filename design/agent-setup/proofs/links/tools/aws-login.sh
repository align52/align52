# aws-login: aws login (console sign-in), if this version has it
CMD=(aws login --region us-east-1); VERSION_CMD="aws --version"
SENDS=(--send 'AWS Region.*:=>us-east-1\r')
