# pulumi: pulumi login to the Pulumi Cloud
CMD=(pulumi login); VERSION_CMD="pulumi version"
SENDS=(--send 'access token from[^\n]*=>\r')
