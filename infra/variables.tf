variable "project_name" {
  description = "Name of the project; it prefixes the name of every resource."
  type        = string
  default     = "verifactu-trace"
}

variable "aws_region" {
  description = "AWS region where everything is created. It must be in the European Union (GDPR)."
  type        = string
  default     = "eu-north-1"

  # An explicit list, not the prefix `eu-`: London (eu-west-2) and Zurich (eu-central-2) have it
  # too, and the United Kingdom and Switzerland are not in the European Union.
  validation {
    condition = contains(
      ["eu-central-1", "eu-west-1", "eu-west-3", "eu-north-1", "eu-south-1", "eu-south-2"],
      var.aws_region
    )
    error_message = "The region must be one of the European Union: eu-central-1 (Frankfurt), eu-west-1 (Ireland), eu-west-3 (Paris), eu-north-1 (Stockholm), eu-south-1 (Milan) or eu-south-2 (Spain)."
  }
}

variable "app_ports" {
  description = "TCP ports of the application that are open to the Internet: the single port of the gateway."
  type        = list(number)
  default     = [80]
}

variable "app_allowed_cidr_blocks" {
  description = "Addresses that can reach the ports of the application."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "data_volume_size_gb" {
  description = "Size, in GB, of the disk that keeps the data of PostgreSQL."
  type        = number
  default     = 10
}

variable "instance_type" {
  description = "Type of the instance that runs the containers. It has to be x86: the images are built for amd64 only."
  type        = string
  default     = "t3.small"
}

variable "image_tag" {
  description = "Tag of the images of the services to run."
  type        = string
  default     = "latest"
}

# Sensitive and without a default value: it is never written in the code. It is passed with
# the TF_VAR_db_password environment variable and used by the compute layer, which gives it to
# the PostgreSQL container.
variable "db_password" {
  description = "Password of the database administrator."
  type        = string
  sensitive   = true

  # Letters and digits only: the password goes into an .env file, where characters such as
  # $, # or quotes would be read as something else.
  validation {
    condition     = length(var.db_password) >= 12 && can(regex("^[A-Za-z0-9]+$", var.db_password))
    error_message = "The password needs at least 12 characters, and only letters and digits."
  }
}

variable "github_subject_prefix" {
  description = "Start of the `sub` claim of the GitHub tokens of this repository, which the role of the pipeline trusts. It is read with: gh api repos/<owner>/<repo>/actions/oidc/customization/sub (field sub_claim_prefix)."
  type        = string
  default     = "repo:pablomatgom@94850300/verifactu-trace@1407520912"
}

variable "state_bucket" {
  description = "Bucket with the Terraform state: the one that providers.tf names. The pipeline reads the state from it."
  type        = string
  default     = "verifactu-trace-tfstate-529470780070"
}
