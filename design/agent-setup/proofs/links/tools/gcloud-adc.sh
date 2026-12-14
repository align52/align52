# gcloud-adc: gcloud auth application-default login
export CLOUDSDK_CORE_DISABLE_USAGE_REPORTING=1 CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK=1
CMD=(gcloud auth application-default login); VERSION_CMD="gcloud --version"; TIMEOUT=40
